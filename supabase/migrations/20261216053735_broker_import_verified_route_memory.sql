create table rr_dispatch_private.broker_import_route_memory (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null, load_number text not null, broker_email text not null,
 thread jsonb, reason text, verified_at timestamptz not null default clock_timestamp(),
 claimed_load_id uuid, claimed_at timestamptz,
 check ((thread is null) <> (reason is null))
);
create index broker_import_route_recent_idx on rr_dispatch_private.broker_import_route_memory(owner_id,load_number,broker_email,verified_at desc);
alter table rr_dispatch_private.broker_import_route_memory enable row level security;
revoke all on rr_dispatch_private.broker_import_route_memory from public,anon,authenticated,service_role;
create function rr_dispatch_private.stage_broker_import_route(p_actor uuid,p_load_number text,p_broker text,p_thread jsonb,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare scope_ text;
begin
 scope_:=rr_dispatch_private.broker_email_scope(p_broker);
 if p_actor is null or p_actor is distinct from rr_dispatch_private.broker_watch_owner()
   or p_load_number is null or p_load_number !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$'
   or p_broker is null or p_broker is distinct from lower(p_broker) or scope_ is null
   then return false;end if;
 if p_thread is null then
   if p_reason is null or p_reason not in ('incomplete_mailbox','no_matching_thread','ambiguous_thread','unverified_team','mailbox_unavailable') then return false;end if;
 else
   if p_reason is not null or jsonb_typeof(p_thread) is distinct from 'object' or octet_length(p_thread::text)>18000
   or jsonb_typeof(p_thread->'to') is distinct from 'array' or jsonb_typeof(p_thread->'cc') is distinct from 'array'
   or position(lower(p_load_number) in lower(coalesce(p_thread->>'subject','')))=0
   or rr_dispatch_private.broker_email_scope(p_thread->>'sender') is distinct from scope_
   or p_thread->>'receivedAt' is null
   or (p_thread->>'receivedAt')::timestamptz < clock_timestamp()-interval '7 days'
   or jsonb_array_length(p_thread->'to')<1 or jsonb_array_length((p_thread->'to')||(p_thread->'cc'))>7
   or exists(select from jsonb_array_elements((p_thread->'to')||(p_thread->'cc')) a where jsonb_typeof(a)<>'string'
       or rr_dispatch_private.broker_email_scope(a#>>'{}') is distinct from scope_
       or a#>>'{}' in ('nartaexpress@hotmail.com','docs@nartaexpress.com'))
   then return false;end if;
 end if;
 insert into rr_dispatch_private.broker_import_route_memory(owner_id,load_number,broker_email,thread,reason)
 values(p_actor,p_load_number,p_broker,p_thread,p_reason);
 return true;
end $$;
revoke all on function rr_dispatch_private.stage_broker_import_route(uuid,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function rr_dispatch_private.stage_broker_import_route(uuid,text,text,jsonb,text) to service_role;
create function public.rr_stage_broker_import_route(p_actor uuid,p_load_number text,p_broker text,p_thread jsonb,p_reason text)
returns boolean language sql set search_path='' as $$
 select rr_dispatch_private.stage_broker_import_route(p_actor,p_load_number,p_broker,p_thread,p_reason)
$$;
revoke all on function public.rr_stage_broker_import_route(uuid,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.rr_stage_broker_import_route(uuid,text,text,jsonb,text) to service_role;
create function rr_dispatch_private.attach_broker_import_route()
returns trigger language plpgsql security definer set search_path='' as $$
declare ctx jsonb; staged rr_dispatch_private.broker_import_route_memory;
begin
 if new.load_type is distinct from 'FREIGHT' or new.status is distinct from 'assigned' or new.cancelled_at is not null then return new;end if;
 if TG_OP='UPDATE' then
   if old.status='assigned' and old.load_number=new.load_number and old.operator_id=new.operator_id
     and rr_lease_private.pickup_bol_recipient(old) is not distinct from rr_lease_private.pickup_bol_recipient(new) then return new;end if;
 end if;
 ctx:=rr_dispatch_private.broker_auto_context(new.id);
 if ctx is null or ctx->>'brokerEmail' is null then return new;end if;
 select * into staged from rr_dispatch_private.broker_import_route_memory
 where owner_id=(ctx->>'ownerId')::uuid and load_number=ctx->>'loadNumber'
 and broker_email=ctx->>'brokerEmail' and verified_at>=clock_timestamp()-interval '2 hours'
 and (reason is null or reason not in ('incomplete_mailbox','mailbox_unavailable'))
 order by verified_at desc,id desc limit 1 for update;
 if found and staged.thread is not null and staged.claimed_load_id is null
    and rr_dispatch_private.broker_mail_route_store(new.id,staged.broker_email,staged.load_number,staged.thread,null) then
 update rr_dispatch_private.broker_import_route_memory set claimed_load_id=new.id,claimed_at=clock_timestamp() where id=staged.id;
 end if;
 return new;
exception when others then
 -- Assignment must remain available; the existing mailbox monitor resolves the route later.
 return new;
end $$;
revoke all on function rr_dispatch_private.attach_broker_import_route() from public,anon,authenticated,service_role;
create trigger rr_attach_broker_import_route after insert or update of status,broker_rules,steps,operator_id,load_number on public.rr_lease_loads
for each row execute function rr_dispatch_private.attach_broker_import_route();
