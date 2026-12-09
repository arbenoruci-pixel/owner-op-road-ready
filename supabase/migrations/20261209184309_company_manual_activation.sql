begin;
set local lock_timeout='4s';

-- This is company-owned first activation, not an endpoint for another user's
-- login OTP. Only a hash of the manually shared code is retained. The binding
-- survives invitation/owner removal so a managed identity never turns into an
-- unrestricted email identity when its original company access is removed.
create table rr_lease_private.company_admin_activations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  invite_id uuid not null unique,
  origin_invite_id uuid not null,
  email text not null check(email=lower(btrim(email)) and length(email) between 3 and 254),
  nonce uuid not null default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete cascade,
  provenance text not null default 'worker_created' check(provenance in ('worker_created','legacy_reviewed')),
  evidence jsonb not null default '{}'::jsonb check(jsonb_typeof(evidence)='object'),
  state text not null default 'reserved' check(state in ('reserved','issued','claimed','complete','failed')),
  code_hash text check(code_hash is null or code_hash ~ '^[0-9a-f]{64}$'),
  generation integer not null default 0 check(generation>=0),
  failures integer not null default 0 check(failures between 0 and 5),
  created_at timestamptz not null default now(),
  issued_at timestamptz,
  expires_at timestamptz,
  attempt_id uuid,
  claimed_at timestamptz,
  claim_expires_at timestamptz,
  session_id uuid,
  completed_at timestamptz,
  unique(owner_id,email),
  check(state<>'issued' or (code_hash is not null and user_id is not null and expires_at is not null)),
  check(state<>'claimed' or (attempt_id is not null and claimed_at is not null and claim_expires_at is not null)),
  check(state<>'complete' or (user_id is not null and session_id is not null and completed_at is not null)),
  check(provenance<>'legacy_reviewed' or evidence<>'{}'::jsonb)
);
alter table rr_lease_private.company_admin_activations enable row level security;
revoke all on rr_lease_private.company_admin_activations from public,anon,authenticated,service_role;

create function rr_lease_private.activation_context(p rr_lease_private.company_admin_activations)
returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('id',p.invite_id,'originInviteId',p.origin_invite_id,'reservationId',p.id,'ownerId',p.owner_id,
   'email',p.email,'userId',p.user_id,'nonce',p.nonce,'generation',p.generation);
$$;

create function rr_lease_private.activation_owner_live(p_owner uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.users u join public.rr_lease_operators o on o.carrier_user_id=u.id
   where u.id=p_owner and o.workspace_kind='carrier' and u.email_confirmed_at is not null
     and not coalesce(u.is_anonymous,false) and u.deleted_at is null
     and (u.banned_until is null or u.banned_until<=now()));
$$;

create function rr_lease_private.activation_invite_live(p rr_lease_private.company_admin_activations,p_active boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
 select rr_lease_private.activation_owner_live(p.owner_id) and exists(
   select 1 from rr_lease_private.company_admin_memberships m
   where m.id=p.invite_id and m.owner_id=p.owner_id and m.email=p.email
     and ((not p_active and m.status='pending' and m.expires_at>now())
       or (p_active and m.status='active' and m.member_id=p.user_id))
     and (m.created_by=p.owner_id or exists(select 1 from rr_lease_private.company_admin_memberships creator
       where creator.owner_id=p.owner_id and creator.member_id=m.created_by and creator.status='active')));
$$;

create function rr_lease_private.activation_provenance(p rr_lease_private.company_admin_activations,p_user uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select (p.user_id is null or p.user_id=p_user) and exists(select 1 from auth.users u where u.id=p_user
   and lower(u.email)=p.email and (
     (p.provenance='legacy_reviewed' and p.user_id=p_user and p.evidence<>'{}'::jsonb)
     or (p.provenance='worker_created'
       and u.raw_app_meta_data->'rr_company_activation'->>'reservation_id'=p.id::text
       and u.raw_app_meta_data->'rr_company_activation'->>'owner_id'=p.owner_id::text
       and u.raw_app_meta_data->'rr_company_activation'->>'invite_id'=p.origin_invite_id::text
       and u.raw_app_meta_data->'rr_company_activation'->>'nonce'=p.nonce::text)));
$$;

-- An account with any business/personal records is never eligible for a code
-- visible to the owner. Inspect ownership FKs and the application's explicit
-- UUID ownership columns; return a boolean without exposing those records.
create function rr_lease_private.activation_has_data(p_user uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare link record; present boolean;
begin
 for link in
   select distinct n.nspname,c.relname,a.attname
   from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
   join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
   where c.relkind in ('r','p') and n.nspname not in ('auth','pg_catalog','information_schema')
     and n.nspname not like 'pg_%'
     and c.oid<>'rr_lease_private.company_admin_activations'::regclass
     and a.atttypid='uuid'::regtype and (
       a.attname in ('user_id','owner_id','carrier_user_id','driver_user_id')
       or exists(select 1 from pg_catalog.pg_constraint k where k.contype='f'
         and k.conrelid=c.oid and k.confrelid='auth.users'::regclass and a.attnum=any(k.conkey)))
 loop
   execute format('select exists(select 1 from %I.%I where %I=$1)',link.nspname,link.relname,link.attname)
     into present using p_user;
   if present then return true; end if;
 end loop;
 return false;
end;
$$;

create function rr_lease_private.activation_user_eligible(p rr_lease_private.company_admin_activations,p_user uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare u auth.users;
begin
 select * into u from auth.users where id=p_user;
 if not found or not rr_lease_private.activation_provenance(p,p_user)
   or u.email_confirmed_at is not null or u.phone_confirmed_at is not null
   or nullif(u.phone,'') is not null or u.last_sign_in_at is not null
   or coalesce(u.is_anonymous,false) or u.deleted_at is not null
   or (u.banned_until is not null and u.banned_until>now())
   or coalesce(u.role,'authenticated')<>'authenticated' then return false; end if;
 if exists(select 1 from auth.identities i where i.user_id=p_user and
     (i.provider<>'email' or lower(coalesce(i.identity_data->>'email',p.email))<>p.email
       or coalesce((i.identity_data->>'email_verified')::boolean,false)))
   or exists(select 1 from auth.mfa_factors where user_id=p_user)
   or exists(select 1 from auth.sessions where user_id=p_user)
   or exists(select 1 from auth.refresh_tokens where user_id=p_user::text)
   or exists(select 1 from rr_lease_private.operator_invites where email=p.email)
   or exists(select 1 from rr_lease_private.company_admin_memberships m
     where m.email=p.email and m.id<>p.invite_id and m.status in ('pending','active')
       and (m.owner_id<>p.owner_id or m.member_id is not null))
   or rr_lease_private.activation_has_data(p_user) then return false; end if;
 return true;
end;
$$;

-- All activation operations take company -> invitation -> activation locks.
-- They never hold a database transaction open across an Auth HTTP request.
create function rr_lease_private.lock_activation(p_id uuid)
returns rr_lease_private.company_admin_activations language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 select * into p from rr_lease_private.company_admin_activations where id=p_id;
 if not found then return null; end if;
 perform id from public.rr_lease_operators where carrier_user_id=p.owner_id and workspace_kind='carrier' for update;
 -- Renewal may have changed the invitation while the company lock waited.
 select * into p from rr_lease_private.company_admin_activations where id=p_id;
 perform id from rr_lease_private.company_admin_memberships where id=p.invite_id for update;
 select * into p from rr_lease_private.company_admin_activations where id=p_id for update;
 return p;
end;
$$;

create function public.rr_company_activation_reserve(p_owner uuid,p_email text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare mailbox text:=lower(btrim(p_email)); p rr_lease_private.company_admin_activations; invitation uuid; candidate uuid;
begin
 if auth.uid() is distinct from p_owner or not rr_lease_private.activation_owner_live(p_owner) then
   raise exception 'Only the company owner can create an activation code' using errcode='42501'; end if;
 if mailbox is null or length(mailbox)>254 or mailbox !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
   or mailbox ~ '[[:cntrl:],;<>]' then raise exception 'Enter one valid email address' using errcode='22023'; end if;
 perform rr_lease_private.lock_company_team(p_owner);
 perform pg_advisory_xact_lock(hashtextextended('company_activation:'||mailbox,0));
 select * into p from rr_lease_private.company_admin_activations where owner_id=p_owner and email=mailbox;
 if found and (p.state='complete' or (p.state='claimed' and p.claim_expires_at>now())) then
   raise exception 'Activation is already in progress or complete' using errcode='22023'; end if;
 invitation:=public.rr_company_invite_admin(p_owner,mailbox);
 perform id from rr_lease_private.company_admin_memberships where id=invitation for update;
 if p.id is null then
   if exists(select 1 from auth.users where lower(email)=mailbox) then
     raise exception 'Use the existing account sign-in for this email' using errcode='22023'; end if;
   insert into rr_lease_private.company_admin_activations(owner_id,invite_id,origin_invite_id,email)
     values(p_owner,invitation,invitation,mailbox) returning * into p;
 else
   select * into p from rr_lease_private.company_admin_activations where id=p.id for update;
   if p.invite_id<>invitation then
     update rr_lease_private.company_admin_activations set invite_id=invitation,state='reserved',code_hash=null,
       expires_at=null,attempt_id=null,claimed_at=null,claim_expires_at=null,generation=generation+1
       where id=p.id returning * into p;
   elsif p.state='claimed' and p.claim_expires_at<=now() then
     update rr_lease_private.company_admin_activations set state='failed',code_hash=null
       where id=p.id returning * into p;
   end if;
 end if;
 if not rr_lease_private.activation_invite_live(p) then raise exception 'Invitation unavailable' using errcode='42501'; end if;
 select id into candidate from auth.users where lower(email)=mailbox;
 if candidate is not null then
   -- Recovery after a successful Auth create whose response/bind was lost is
   -- allowed only for this exact trusted server nonce; ordinary duplicates fail.
   if not rr_lease_private.activation_user_eligible(p,candidate) then
     raise exception 'Use the existing account sign-in for this email' using errcode='22023'; end if;
 elsif p.user_id is not null then raise exception 'Activation account unavailable' using errcode='22023';
 end if;
 return rr_lease_private.activation_context(p)||jsonb_build_object('userId',coalesce(p.user_id,candidate));
end;
$$;

create function public.rr_company_activation_bind(p_reservation uuid,p_user uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 p:=rr_lease_private.lock_activation(p_reservation);
 if p.id is null or p.state not in ('reserved','issued','failed') or not rr_lease_private.activation_invite_live(p)
   or not rr_lease_private.activation_user_eligible(p,p_user) then
   raise exception 'Activation account unavailable' using errcode='42501'; end if;
 update rr_lease_private.company_admin_activations set user_id=p_user where id=p.id returning * into p;
 return rr_lease_private.activation_context(p);
end;
$$;

create function public.rr_company_activation_issue(p_reservation uuid,p_hash text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 p:=rr_lease_private.lock_activation(p_reservation);
 if p.id is null or auth.uid() is distinct from p.owner_id or not rr_lease_private.activation_invite_live(p)
   or p.user_id is null or not rr_lease_private.activation_user_eligible(p,p.user_id) then
   raise exception 'Activation code unavailable for this account' using errcode='42501'; end if;
 if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid code hash' using errcode='22023'; end if;
 if p.state='complete' or (p.state='claimed' and p.claim_expires_at>now()) then
   raise exception 'Activation is already in progress or complete' using errcode='22023'; end if;
 if p.issued_at>now()-interval '15 seconds' then raise exception 'Wait briefly before creating another code' using errcode='PT429'; end if;
 update rr_lease_private.company_admin_activations set state='issued',code_hash=p_hash,generation=generation+1,
   failures=0,issued_at=now(),expires_at=least(now()+interval '15 minutes',
     (select expires_at from rr_lease_private.company_admin_memberships where id=p.invite_id)),
   attempt_id=null,claimed_at=null,claim_expires_at=null,session_id=null
   where id=p.id returning * into p;
 return rr_lease_private.activation_context(p)||jsonb_build_object('expiresAt',p.expires_at);
end;
$$;

create function public.rr_company_activation_claim(p_invite uuid,p_email text,p_hash text,p_attempt uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations; target uuid; denied constant jsonb:='{"ok":false,"error":"invalid_or_expired_code"}';
begin
 select id into target from rr_lease_private.company_admin_activations where invite_id=p_invite;
 p:=rr_lease_private.lock_activation(target);
 if p.id is null or p.state<>'issued' or p.expires_at<=now() or p.failures>=5
   or not rr_lease_private.activation_invite_live(p) then return denied; end if;
 if p_attempt is null or lower(btrim(p_email)) is distinct from p.email or p_hash is distinct from p.code_hash then
   -- Return rather than raise: an exception would roll back the failure count.
   update rr_lease_private.company_admin_activations set failures=failures+1,
     state=case when failures+1>=5 then 'failed' else state end,
     code_hash=case when failures+1>=5 then null else code_hash end where id=p.id;
   return denied;
 end if;
 if not rr_lease_private.activation_user_eligible(p,p.user_id) then
   update rr_lease_private.company_admin_activations set state='failed',code_hash=null where id=p.id;
   return denied;
 end if;
 update rr_lease_private.company_admin_activations set state='claimed',code_hash=null,attempt_id=p_attempt,
   claimed_at=now(),claim_expires_at=now()+interval '3 minutes' where id=p.id returning * into p;
 return rr_lease_private.activation_context(p)||jsonb_build_object('ok',true,'attemptId',p.attempt_id);
end;
$$;

create function public.rr_company_activation_check(p_reservation uuid,p_attempt uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 p:=rr_lease_private.lock_activation(p_reservation);
 if p.id is null or p.state<>'claimed' or p.attempt_id is distinct from p_attempt or p.claim_expires_at<=now()
   or not rr_lease_private.activation_invite_live(p)
   or not rr_lease_private.activation_user_eligible(p,p.user_id) then return '{"ok":false}'::jsonb; end if;
 return rr_lease_private.activation_context(p)||jsonb_build_object('ok',true,'attemptId',p.attempt_id);
end;
$$;

-- A recipient session is an Auth-issued session for this exact identity,
-- created after provisioning (or a consumed company code). This also lets a
-- recipient who independently verified their own mailbox finish normally.
-- Caller-controlled user metadata
-- and an owner's JWT cannot satisfy this predicate.
create function rr_lease_private.activation_recipient_session(p rr_lease_private.company_admin_activations,p_session uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(auth.uid()=p.user_id and auth.jwt()->>'session_id'=p_session::text
   and rr_lease_private.activation_provenance(p,p.user_id)
   and exists(select 1 from auth.users u where u.id=p.user_id and lower(u.email)=p.email
     and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
     and (u.banned_until is null or u.banned_until<=now()))
   and exists(select 1 from auth.sessions s where s.id=p_session and s.user_id=p.user_id
     and s.created_at>=coalesce(p.claimed_at,p.created_at) and s.created_at<=now()),false);
$$;

create function public.rr_company_activation_finalize(p_reservation uuid,p_attempt uuid,p_session uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 p:=rr_lease_private.lock_activation(p_reservation);
 if p.id is null or p_attempt is null or p.claimed_at is null or p.attempt_id is distinct from p_attempt
   or not rr_lease_private.activation_recipient_session(p,p_session) then return '{"ok":false}'::jsonb; end if;
 if p.state='complete' and p.session_id=p_session and rr_lease_private.activation_invite_live(p,true) then
   return jsonb_build_object('ok',true,'ownerId',p.owner_id); end if;
 if p.state<>'claimed' or p.claim_expires_at<=now() or not rr_lease_private.activation_invite_live(p)
   or exists(select 1 from public.rr_lease_operators where carrier_user_id=p.user_id)
   or exists(select 1 from rr_lease_private.company_admin_memberships where member_id=p.user_id and status='active')
   then return '{"ok":false}'::jsonb; end if;
 -- Membership and completion become visible together. There is no partially
 -- active member that could pass a service-side membership check.
 update rr_lease_private.company_admin_memberships set status='active',member_id=p.user_id,accepted_at=now()
   where id=p.invite_id;
 update rr_lease_private.company_admin_activations set state='complete',session_id=p_session,
   completed_at=now(),code_hash=null where id=p.id;
 return jsonb_build_object('ok',true,'ownerId',p.owner_id);
end;
$$;

create function public.rr_company_activation_abort(p_reservation uuid,p_attempt uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare p rr_lease_private.company_admin_activations;
begin
 p:=rr_lease_private.lock_activation(p_reservation);
 if p.id is null or p.state<>'claimed' or p.attempt_id is distinct from p_attempt then return false; end if;
 update rr_lease_private.company_admin_activations set state='failed',code_hash=null where id=p.id;
 return true;
end;
$$;

-- Completion is an additional access gate for managed identities. A verified
-- Auth session alone, or a partially completed acceptance, grants no company
-- data while the service-side activation is unfinished.
create function rr_lease_private.activation_scope_allows(p_owner uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select p_actor is not null and not exists(select 1 from rr_lease_private.company_admin_activations a
   where a.user_id=p_actor and (a.owner_id is distinct from p_owner or a.state<>'complete'));
$$;
create or replace function rr_lease_private.company_access(p_owner uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(p_actor=auth.uid() and (p_owner=p_actor or exists (
   select 1 from rr_lease_private.company_admin_memberships m where m.owner_id=p_owner and m.member_id=p_actor
   and m.status='active' and not exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=p_actor)))
   and rr_lease_private.activation_scope_allows(p_owner,p_actor),false);
$$;
create or replace function rr_lease_private.company_owner_for_actor(p_actor uuid) returns uuid
language sql stable security definer set search_path='' as $$
 select case when p_actor=auth.uid() then coalesce(
   (select o.carrier_user_id from public.rr_lease_operators o where o.carrier_user_id=p_actor
     and rr_lease_private.company_access(o.carrier_user_id,p_actor) limit 1),
   (select m.owner_id from rr_lease_private.company_admin_memberships m where m.member_id=p_actor and m.status='active'
     and rr_lease_private.company_access(m.owner_id,p_actor))) end;
$$;
-- Preserve the deployed driver-claim policy, including a disabled claim
-- function. Add a managed-identity guard without reinstating older behavior.
do $$
declare definition text; guarded text;
begin
 definition:=pg_get_functiondef('public.rr_lease_claim_membership()'::regprocedure);
 guarded:=regexp_replace(definition,'\mbegin\M',
   'begin if exists(select 1 from rr_lease_private.company_admin_activations where user_id=auth.uid()) then return 0; end if;','i');
 if guarded=definition then raise exception 'Expected driver claim function body'; end if;
 execute guarded;
end;
$$;
create or replace function public.rr_company_pending_admin_invites()
returns table(id uuid,company_name text,expires_at timestamptz) language sql stable security definer set search_path='' as $$
 select m.id,o.company_name,m.expires_at from auth.users u
 join rr_lease_private.company_admin_memberships m on m.email=lower(u.email)
 join public.rr_lease_operators o on o.carrier_user_id=m.owner_id and o.workspace_kind='carrier'
 left join rr_lease_private.company_admin_activations a on a.user_id=u.id
 where u.id=auth.uid() and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=now())
   and ((m.status='pending' and m.expires_at>now()) or (m.status='active' and m.member_id=u.id
     and a.invite_id=m.id and a.state<>'complete'))
   and (a.id is null or (a.owner_id=m.owner_id and (a.state='complete' or (
     a.invite_id=m.id and (a.state<>'claimed' or a.claim_expires_at<=now())
     and rr_lease_private.activation_invite_live(a,m.status='active')
     and exists(select 1 from auth.sessions s where s.id::text=auth.jwt()->>'session_id'
       and rr_lease_private.activation_recipient_session(a,s.id))))));
$$;

-- Keep the established verified-account acceptance contract and add a durable
-- scope check. The public RPC still requires the recipient's own Auth JWT.
create or replace function public.rr_company_accept_admin(p_invite_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); mailbox text; target uuid; invitation rr_lease_private.company_admin_memberships;
 p rr_lease_private.company_admin_activations; recipient_session uuid;
begin
 select lower(u.email) into mailbox from auth.users u where u.id=actor and u.email_confirmed_at is not null
   and not coalesce(u.is_anonymous,false) and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=now()) for no key update;
 if mailbox is null then raise exception 'Sign in with the verified email from the invitation' using errcode='42501'; end if;
 select m.owner_id into target from rr_lease_private.company_admin_memberships m where m.id=p_invite_id and (m.email=mailbox or m.member_id=actor);
 if exists(select 1 from rr_lease_private.company_admin_activations a where a.user_id=actor and a.owner_id is distinct from target) then
   raise exception 'This company-managed account belongs to its original company' using errcode='42501'; end if;
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=target for update;
 if not found then raise exception 'Invitation unavailable for this account' using errcode='42501'; end if;
 select m.* into invitation from rr_lease_private.company_admin_memberships m where m.id=p_invite_id for update;
 select * into p from rr_lease_private.company_admin_activations where user_id=actor for update;
 if p.id is not null and p.state<>'complete' then
   -- A failed response or successful mailbox verification can leave the
   -- recipient with their own verified session. Authenticated acceptance can
   -- finish only this bound invitation after any live worker claim has ended.
   select s.id into recipient_session from auth.sessions s
     where s.id::text=auth.jwt()->>'session_id' and s.user_id=actor;
   if p.invite_id is distinct from invitation.id or p.owner_id is distinct from target
     or (p.state='claimed' and p.claim_expires_at>now())
     or not rr_lease_private.activation_recipient_session(p,recipient_session)
     or not rr_lease_private.activation_invite_live(p,invitation.status='active')
     or exists(select 1 from public.rr_lease_operators where carrier_user_id=actor)
     or exists(select 1 from rr_lease_private.company_admin_memberships
       where member_id=actor and status='active' and id<>invitation.id) then
     raise exception 'Activation is unavailable or still finishing. Sign in again and retry shortly.' using errcode='42501'; end if;
   update rr_lease_private.company_admin_memberships set status='active',member_id=actor,accepted_at=coalesce(accepted_at,now())
     where id=invitation.id;
   update rr_lease_private.company_admin_activations set state='complete',session_id=recipient_session,
     completed_at=now(),code_hash=null where id=p.id;
   return target;
 end if;
 if invitation.status='active' and invitation.member_id=actor and rr_lease_private.company_access(target,actor) then return target; end if;
 if invitation.status<>'pending' or invitation.expires_at<=now() or invitation.email is distinct from mailbox or actor=target
   or (invitation.created_by<>target and not exists(select 1 from rr_lease_private.company_admin_memberships creator
     where creator.owner_id=target and creator.member_id=invitation.created_by and creator.status='active')) then
   raise exception 'Invitation unavailable for this account' using errcode='42501'; end if;
 if exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=actor)
   or exists(select 1 from rr_lease_private.company_admin_memberships m where m.member_id=actor and m.status='active') then
   raise exception 'This account already manages a company. Use a separate office email.' using errcode='22023'; end if;
 update rr_lease_private.company_admin_memberships set status='active',member_id=actor,accepted_at=now() where id=invitation.id;
 return target;
end;
$$;

-- These service paths verify an actor upstream and intentionally have no user
-- JWT. Keep the permanent managed-identity scope gate in those paths too.
do $$
declare signature text; definition text; old_guard text; new_guard text;
begin
 for signature,old_guard,new_guard in values
   ('rr_lease_private.invoice_request_before_tracking(uuid,uuid)',
    'if p_actor is null or (case when auth.uid() is not null then',
    'if not rr_lease_private.activation_scope_allows(carrier,p_actor) or p_actor is null or (case when auth.uid() is not null then'),
   ('public.rr_company_import_report(uuid,uuid,text,text,text,text,jsonb,jsonb)',
    'if company_owner is null or p_actor is null then',
    'if company_owner is null or p_actor is null or not rr_lease_private.activation_scope_allows(company_owner,p_actor) then')
 loop
   definition:=pg_get_functiondef(signature::regprocedure);
   if (length(definition)-length(replace(definition,old_guard,'')))/length(old_guard)<>1 then
     raise exception 'Expected one service membership guard in %',signature; end if;
   execute replace(definition,old_guard,new_guard);
 end loop;
end;
$$;

revoke all on function rr_lease_private.activation_context(rr_lease_private.company_admin_activations),
 rr_lease_private.activation_owner_live(uuid),rr_lease_private.activation_invite_live(rr_lease_private.company_admin_activations,boolean),
 rr_lease_private.activation_provenance(rr_lease_private.company_admin_activations,uuid),rr_lease_private.activation_has_data(uuid),
 rr_lease_private.activation_user_eligible(rr_lease_private.company_admin_activations,uuid),rr_lease_private.lock_activation(uuid),
 rr_lease_private.activation_recipient_session(rr_lease_private.company_admin_activations,uuid),
 rr_lease_private.activation_scope_allows(uuid,uuid)
 from public,anon,authenticated,service_role;
revoke all on function public.rr_company_activation_reserve(uuid,text),public.rr_company_activation_issue(uuid,text),
 public.rr_company_activation_bind(uuid,uuid),public.rr_company_activation_claim(uuid,text,text,uuid),
 public.rr_company_activation_check(uuid,uuid),public.rr_company_activation_finalize(uuid,uuid,uuid),
 public.rr_company_activation_abort(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_activation_reserve(uuid,text),public.rr_company_activation_issue(uuid,text),
 public.rr_company_activation_finalize(uuid,uuid,uuid) to authenticated;
grant execute on function public.rr_company_activation_bind(uuid,uuid),public.rr_company_activation_claim(uuid,text,text,uuid),
 public.rr_company_activation_check(uuid,uuid),
 public.rr_company_activation_abort(uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
