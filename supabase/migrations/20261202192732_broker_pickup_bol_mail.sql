begin;
set local lock_timeout = '4s';

-- rr_lease_documents already has a unique (load_id, kind, sha256) key; repeated
-- filing of the same original cannot create a new send for the same pickup.
create table rr_lease_private.pickup_bol_mail (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.rr_lease_documents(id),
  stop_key text not null, recipient text not null, actor uuid not null,
  status text not null check(status in ('preparing','sending','accepted','review','retry')),
  claim uuid not null default gen_random_uuid(), changed_at timestamptz not null default clock_timestamp(),
  unique(document_id,stop_key,recipient)
);
alter table rr_lease_private.pickup_bol_mail enable row level security;
revoke all on rr_lease_private.pickup_bol_mail from public,anon,authenticated,service_role;

create function rr_lease_private.pickup_bol_recipient(l public.rr_lease_loads)
returns text language sql immutable set search_path='' as $$
  with candidates(address) as (
    select l.broker_rules->>'brokerEmail' where l.broker_rules ? 'brokerEmail'
    union all
    select candidate from (
      select l.broker_rules->>'broker_email' as candidate union all
      select l.broker_rules#>>'{brokerContact,email}' union all
      select step->>'brokerEmail' from jsonb_array_elements(l.steps) step
        where lower(btrim(step->>'title'))='broker contact'
    ) legacy where not l.broker_rules ? 'brokerEmail' and nullif(btrim(candidate),'') is not null
  ), normalized as (select lower(btrim(address)) as email from candidates)
  select case when count(distinct email)=1 and bool_and(length(email)<=254 and
    email ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$') then min(email) end from normalized
$$;

create function rr_lease_private.pickup_bol_mail_state(m rr_lease_private.pickup_bol_mail)
returns text language sql stable set search_path='' as $$
  select case
    when m.status='sending' and m.changed_at < now()-interval '2 minutes' then 'review'
    when m.status='preparing' and m.changed_at < now()-interval '2 minutes' then 'retry'
    when m.status='preparing' then 'sending'
    else coalesce(m.status,'ready') end
$$;

create function rr_lease_private.broker_bol_status(p_actor uuid,p_load_id uuid,p_stop_key text,p_document_id uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare recipient_email text; can_send boolean; result text;
begin
  select rr_lease_private.pickup_bol_recipient(l), d.byte_size<=2900000 and
    o.carrier_user_id=rr_lease_private.pod_office_mail_carrier() and
    not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
  into recipient_email,can_send
  from rr_lease_private.pickup_bol_documents(p_actor,p_load_id,p_stop_key) d
    join public.rr_lease_loads l on l.id=d.load_id
    join public.rr_lease_operators o on o.id=l.operator_id where d.id=p_document_id;
  if not found then raise insufficient_privilege using message='Pickup BOL unavailable'; end if;
  if recipient_email is not null then
    select rr_lease_private.pickup_bol_mail_state(m) into result from rr_lease_private.pickup_bol_mail m
      where m.document_id=p_document_id and m.stop_key=p_stop_key and m.recipient=recipient_email;
  end if;
  if coalesce(result,'ready') in ('ready','retry') and (recipient_email is null or can_send is not true) then result:='unavailable'; end if;
  return jsonb_build_object('status',coalesce(result,'ready'),'recipient',recipient_email);
end $$;
create function public.rr_driver_bol_mail_status(p_load_id uuid,p_stop_key text,p_document_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.broker_bol_status(auth.uid(),p_load_id,p_stop_key,p_document_id)
$$;

-- Only the Edge sender can reserve a dispatch. Its actor comes from GoTrue's
-- verified user endpoint, never from a driver-supplied id.
create function public.rr_claim_broker_bol_mail(p_actor uuid,p_load_id uuid,p_stop_key text,p_document_id uuid,p_recipient text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare state jsonb; m rr_lease_private.pickup_bol_mail; d public.rr_lease_documents; load_number text; bytes text;
begin
  select l.load_number into load_number from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id where l.id=p_load_id for share of l,o;
  state:=rr_lease_private.broker_bol_status(p_actor,p_load_id,p_stop_key,p_document_id);
  if p_recipient is null or state->>'recipient' is distinct from p_recipient then
    raise exception 'Broker contact changed. Review the recipient again.' using errcode='22023';
  end if;
  if state->>'status' not in ('ready','retry') then return state; end if;
  insert into rr_lease_private.pickup_bol_mail as q (document_id,stop_key,recipient,actor,status)
    values(p_document_id,p_stop_key,p_recipient,p_actor,'preparing')
    on conflict(document_id,stop_key,recipient) do update set actor=excluded.actor,status='preparing',claim=gen_random_uuid(),changed_at=clock_timestamp()
    where q.status='retry' or (q.status='preparing' and q.changed_at<clock_timestamp()-interval '2 minutes')
    returning * into m;
  if not found then return rr_lease_private.broker_bol_status(p_actor,p_load_id,p_stop_key,p_document_id); end if;
  select * into strict d from public.rr_lease_documents where id=p_document_id;
  if d.storage_backend='database' then
    select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
       into bytes from rr_lease_private.document_chunks c where c.document_id=d.id;
  end if;
  return jsonb_build_object('status','preparing','jobId',m.id,'claim',m.claim,'recipient',p_recipient,'loadNumber',load_number,
    'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path,'bytes',bytes);
end $$;

create function public.rr_advance_broker_bol_mail(p_job uuid,p_claim uuid,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
declare m rr_lease_private.pickup_bol_mail; lid uuid; state jsonb;
begin
  select * into m from rr_lease_private.pickup_bol_mail where id=p_job and claim=p_claim;
  if not found then return false; end if;
  if p_status='sending' then
    select d.load_id into lid from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
      join public.rr_lease_operators o on o.id=l.operator_id where d.id=m.document_id for share of l,o,d;
    state:=rr_lease_private.broker_bol_status(m.actor,lid,m.stop_key,m.document_id);
    if state->>'recipient' is distinct from m.recipient or rr_lease_private.pod_office_mail_carrier() is null then return false; end if;
  end if;
  update rr_lease_private.pickup_bol_mail set status=p_status,changed_at=clock_timestamp()
  where id=p_job and claim=p_claim and (
    (status='preparing' and p_status='sending' and changed_at>=clock_timestamp()-interval '2 minutes') or
    (p_status='retry' and status in ('preparing','sending')) or
    (status='sending' and p_status in ('accepted','review'))
  );
  return found;
end $$;

revoke all on function rr_lease_private.pickup_bol_recipient(public.rr_lease_loads),
  rr_lease_private.pickup_bol_mail_state(rr_lease_private.pickup_bol_mail),
  rr_lease_private.broker_bol_status(uuid,uuid,text,uuid),public.rr_driver_bol_mail_status(uuid,text,uuid),
  public.rr_claim_broker_bol_mail(uuid,uuid,text,uuid,text),public.rr_advance_broker_bol_mail(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_bol_mail_status(uuid,text,uuid) to authenticated;
grant execute on function public.rr_claim_broker_bol_mail(uuid,uuid,text,uuid,text),public.rr_advance_broker_bol_mail(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
