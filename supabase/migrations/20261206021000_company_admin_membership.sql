begin;
set local lock_timeout='4s';

-- The carrier stays the legal owner of every workspace. Delegation is scoped to
-- its owner UUID and, once accepted, bound to an authenticated account UUID.
create table rr_lease_private.company_admin_memberships (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  email text not null check (email=lower(btrim(email)) and length(email) between 3 and 254),
  member_id uuid references auth.users(id) on delete cascade,
  status text not null default 'pending' check(status in ('pending','active','revoked')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '7 days'),
  accepted_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz,
  check (owner_id is distinct from member_id),
  check ((accepted_at is null)=(member_id is null)),
  check (status <> 'pending' or member_id is null),
  check (status <> 'active' or member_id is not null),
  check ((status='revoked')=(revoked_at is not null) and (revoked_at is null)=(revoked_by is null))
);
alter table rr_lease_private.company_admin_memberships enable row level security;
revoke all on rr_lease_private.company_admin_memberships from public,anon,authenticated,service_role;
create unique index rr_company_admin_open_email on rr_lease_private.company_admin_memberships(owner_id,email) where status in ('pending','active');
-- Office finance and worklist RPCs use one company scope per signed-in account.
create unique index rr_company_admin_active_account on rr_lease_private.company_admin_memberships(member_id) where status='active';
create index rr_company_admin_incoming on rr_lease_private.company_admin_memberships(email) where status='pending';

create function rr_lease_private.company_access(p_owner uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(p_actor=auth.uid() and (p_owner=p_actor or exists (
   select 1 from rr_lease_private.company_admin_memberships m where m.owner_id=p_owner and m.member_id=p_actor
   and m.status='active' and not exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=p_actor)
 )),false);
$$;
create function rr_lease_private.company_owner_for_actor(p_actor uuid) returns uuid
language sql stable security definer set search_path='' as $$
 select case when p_actor=auth.uid() then coalesce(
   (select o.carrier_user_id from public.rr_lease_operators o where o.carrier_user_id=p_actor limit 1),
   (select m.owner_id from rr_lease_private.company_admin_memberships m where m.member_id=p_actor and m.status='active')
 ) end;
$$;
create function public.rr_company_my_offices()
returns table(owner_id uuid,role text) language sql stable security definer set search_path='' as $$
 select o.carrier_user_id, case when o.carrier_user_id=auth.uid() then 'owner' else 'admin' end
 from public.rr_lease_operators o where o.workspace_kind='carrier' and rr_lease_private.company_access(o.carrier_user_id,auth.uid());
$$;
create function public.rr_company_office_operators()
returns setof public.rr_lease_operators language sql stable security definer set search_path='' as $$
 select o.* from public.rr_lease_operators o where rr_lease_private.company_access(o.carrier_user_id,auth.uid()) order by o.company_name,o.id;
$$;

create function public.rr_company_team(p_owner uuid)
returns table(id uuid,email text,status text,created_at timestamptz,accepted_at timestamptz,expires_at timestamptz,revoked_at timestamptz)
language sql stable security definer set search_path='' as $$
 select m.id,m.email,case when m.status='pending' and m.expires_at<=now() then 'expired' else m.status end,
   m.created_at,m.accepted_at,m.expires_at,m.revoked_at
 from rr_lease_private.company_admin_memberships m where m.owner_id=p_owner and rr_lease_private.company_access(p_owner,auth.uid())
 order by m.created_at desc,m.id;
$$;

-- Serialize each company's team changes, including revocation by a second
-- administrator. Recheck access after acquiring the lock.
create function rr_lease_private.lock_company_team(p_owner uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not rr_lease_private.company_access(p_owner,auth.uid()) then raise exception 'Company access unavailable' using errcode='42501'; end if;
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=p_owner for update;
 if not found or not rr_lease_private.company_access(p_owner,auth.uid()) then raise exception 'Company access unavailable' using errcode='42501'; end if;
end;
$$;
create function public.rr_company_invite_admin(p_owner uuid,p_email text) returns uuid
language plpgsql security definer set search_path='' as $$
declare mailbox text:=lower(btrim(p_email)); existing rr_lease_private.company_admin_memberships; recipient uuid; result uuid; actor uuid:=auth.uid();
begin
 perform rr_lease_private.lock_company_team(p_owner);
 if mailbox is null or length(mailbox)>254 or mailbox !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' or mailbox ~ '[[:cntrl:],;<>]' then raise exception 'Enter one valid email address' using errcode='22023'; end if;
 select u.id into recipient from auth.users u where lower(u.email)=mailbox and u.email_confirmed_at is not null and u.deleted_at is null limit 1;
 if recipient in (p_owner,actor) then raise exception 'This account already has company access' using errcode='22023'; end if;
 if exists(select from rr_lease_private.company_admin_memberships m where m.member_id=recipient and m.owner_id=p_owner and m.status='active') then
   raise exception 'This account already has company access' using errcode='22023'; end if;
 select m.* into existing from rr_lease_private.company_admin_memberships m where m.owner_id=p_owner and m.email=mailbox and m.status in ('pending','active') for update;
 if found then
   if existing.status='active' then raise exception 'This account already has company access' using errcode='22023'; end if;
   if existing.expires_at>now() then return existing.id; end if;
   update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by=actor where id=existing.id;
 end if;
 insert into rr_lease_private.company_admin_memberships(owner_id,email,created_by) values (p_owner,mailbox,actor) returning id into result;
 return result;
end;
$$;

create function public.rr_company_pending_admin_invites()
returns table(id uuid,company_name text,expires_at timestamptz) language sql stable security definer set search_path='' as $$
 select m.id,o.company_name,m.expires_at from auth.users u join rr_lease_private.company_admin_memberships m on m.email=lower(u.email)
 join public.rr_lease_operators o on o.carrier_user_id=m.owner_id and o.workspace_kind='carrier'
 where u.id=auth.uid() and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
 and (u.banned_until is null or u.banned_until<=now()) and m.status='pending' and m.expires_at>now();
$$;
create function public.rr_company_accept_admin(p_invite_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); mailbox text; target uuid; invitation rr_lease_private.company_admin_memberships;
begin
 select lower(u.email) into mailbox from auth.users u where u.id=actor and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
 and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()) for no key update;
 if mailbox is null then raise exception 'Sign in with the verified email from the invitation' using errcode='42501';end if;
 select m.owner_id into target from rr_lease_private.company_admin_memberships m where m.id=p_invite_id and (m.email=mailbox or m.member_id=actor);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=target for update;
 if not found then raise exception 'Invitation unavailable for this account' using errcode='42501'; end if;
 select m.* into invitation from rr_lease_private.company_admin_memberships m where m.id=p_invite_id for update;
 if invitation.status='active' and invitation.member_id=actor and rr_lease_private.company_access(target,actor) then return target; end if;
 if invitation.status<>'pending' or invitation.expires_at<=now() or invitation.email is distinct from mailbox or actor=target
   or (invitation.created_by<>target and not exists (
     select 1 from rr_lease_private.company_admin_memberships creator where creator.owner_id=target
       and creator.member_id=invitation.created_by and creator.status='active'
   )) then
   raise exception 'Invitation unavailable for this account' using errcode='42501'; end if;
 if exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=actor) or
    exists(select 1 from rr_lease_private.company_admin_memberships m where m.member_id=actor and m.status='active') then
   raise exception 'This account already manages a company. Use a separate office email.' using errcode='22023'; end if;
 update rr_lease_private.company_admin_memberships set status='active',member_id=actor,accepted_at=now() where id=invitation.id;
 return target;
end;
$$;

create function public.rr_company_revoke_admin(p_owner uuid,p_invite_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare member rr_lease_private.company_admin_memberships; actor uuid:=auth.uid();
begin
 perform rr_lease_private.lock_company_team(p_owner);
 select m.* into member from rr_lease_private.company_admin_memberships m where m.owner_id=p_owner and m.id=p_invite_id for update;
 if not found then raise exception 'Team member unavailable' using errcode='22023'; end if;
 if member.status='revoked' then return true; end if;
 update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by=actor
 where id=member.id or (owner_id=p_owner and created_by=member.member_id and status='pending');
 return true;
end;
$$;

revoke all on function rr_lease_private.lock_company_team(uuid),rr_lease_private.company_access(uuid,uuid),rr_lease_private.company_owner_for_actor(uuid) from public,anon,authenticated,service_role;
-- Stored policies resolve the private helper at creation time. Private tables
-- and the private schema do not need new Data API grants.
grant execute on function rr_lease_private.company_access(uuid,uuid),rr_lease_private.company_owner_for_actor(uuid) to authenticated;
revoke all on function public.rr_company_my_offices(),public.rr_company_office_operators(),public.rr_company_team(uuid),public.rr_company_invite_admin(uuid,text),public.rr_company_pending_admin_invites(),public.rr_company_accept_admin(uuid),public.rr_company_revoke_admin(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_my_offices(),public.rr_company_office_operators(),public.rr_company_team(uuid),public.rr_company_invite_admin(uuid,text),public.rr_company_pending_admin_invites(),public.rr_company_accept_admin(uuid),public.rr_company_revoke_admin(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
