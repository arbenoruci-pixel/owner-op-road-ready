-- Persist a single case analysis per owner/current-evidence/model/policy digest.
-- Server token plus current owner authentication are required. Unknown provider
-- outcomes keep their claim; refreshing the page cannot repeat paid inference.
begin;
set local lock_timeout='4s';
create table rr_ai_private.advice_cache(
 owner_id uuid not null references auth.users(id) on delete cascade,
 evidence_key text not null check(evidence_key~'^[0-9a-f]{64}$'),
 claim_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz,
 advice jsonb,
 primary key(owner_id,evidence_key),
 check((completed_at is null)=(advice is null))
);
alter table rr_ai_private.advice_cache enable row level security;
revoke all on rr_ai_private.advice_cache from public,anon,authenticated,service_role;

create function rr_ai_private.advice_owner(p_token text)
returns uuid language sql stable security definer set search_path='' as $fn$
 select c.owner_id from rr_ai_private.control c join auth.users u on u.id=c.owner_id
 where c.singleton and c.owner_id=auth.uid() and coalesce(p_token,'')~'^[0-9a-f]{64}$'
  and c.token_hash=extensions.digest(p_token,'sha256') and u.email_confirmed_at is not null
  and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) and to_jsonb(u)->>'deleted_at' is null
  and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)
$fn$;
create function rr_ai_private.advice_claim(p_token text,p_key text,p_claim uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_ai_private.advice_owner(p_token); row_ rr_ai_private.advice_cache;
begin
 if office is null or coalesce(p_key,'')!~'^[0-9a-f]{64}$' or p_claim is null
  or not exists(select 1 from rr_ai_private.control where owner_id=office and enabled) then return null;end if;
 insert into rr_ai_private.advice_cache(owner_id,evidence_key,claim_id) values(office,p_key,p_claim) on conflict do nothing;
 if found then return '{"status":"acquired"}';end if;
 select * into row_ from rr_ai_private.advice_cache where owner_id=office and evidence_key=p_key;
 if row_.completed_at is not null then return jsonb_build_object('status','completed','advice',row_.advice);end if;
 return '{"status":"pending"}';
end $fn$;
create function rr_ai_private.advice_finish(p_token text,p_key text,p_claim uuid,p_advice jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_ai_private.advice_owner(p_token);
begin
 if office is null or coalesce(p_key,'')!~'^[0-9a-f]{64}$' or p_claim is null then return false;end if;
 if jsonb_typeof(p_advice) is distinct from 'object' or octet_length(p_advice::text)>18000 then return false;end if;
 if (select count(*) from jsonb_object_keys(p_advice))<>5
  or not(p_advice ?& array['risk','recommended','alternative','proof','draft'])
  or exists(select 1 from jsonb_each(p_advice) j where jsonb_typeof(j.value)<>'string'
   or length(j.value#>>'{}')>case when j.key='draft' then 900 else 700 end
   or (j.key<>'draft' and length(btrim(j.value#>>'{}'))=0)) then return false;end if;
 update rr_ai_private.advice_cache set advice=p_advice,completed_at=clock_timestamp()
 where owner_id=office and evidence_key=p_key and claim_id=p_claim and completed_at is null;
 return found;
end $fn$;
-- Used only when the server knows no provider request started. The secret
-- prevents a browser from releasing an unresolved claim to buy another call.
create function rr_ai_private.advice_release(p_token text,p_key text,p_claim uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_ai_private.advice_owner(p_token);
begin
 if office is null or coalesce(p_key,'')!~'^[0-9a-f]{64}$' or p_claim is null then return false;end if;
 delete from rr_ai_private.advice_cache where owner_id=office and evidence_key=p_key and claim_id=p_claim and completed_at is null;
 return found;
end $fn$;
create function public.rr_company_ai_advice_claim(p_token text,p_key text,p_claim uuid)
returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.advice_claim(p_token,p_key,p_claim) $fn$;
create function public.rr_company_ai_advice_finish(p_token text,p_key text,p_claim uuid,p_advice jsonb)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.advice_finish(p_token,p_key,p_claim,p_advice) $fn$;
create function public.rr_company_ai_advice_release(p_token text,p_key text,p_claim uuid)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.advice_release(p_token,p_key,p_claim) $fn$;
revoke all on function rr_ai_private.advice_owner(text),rr_ai_private.advice_claim(text,text,uuid),rr_ai_private.advice_finish(text,text,uuid,jsonb),rr_ai_private.advice_release(text,text,uuid),
 public.rr_company_ai_advice_claim(text,text,uuid),public.rr_company_ai_advice_finish(text,text,uuid,jsonb),public.rr_company_ai_advice_release(text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.advice_claim(text,text,uuid),rr_ai_private.advice_finish(text,text,uuid,jsonb),rr_ai_private.advice_release(text,text,uuid),
 public.rr_company_ai_advice_claim(text,text,uuid),public.rr_company_ai_advice_finish(text,text,uuid,jsonb),public.rr_company_ai_advice_release(text,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
