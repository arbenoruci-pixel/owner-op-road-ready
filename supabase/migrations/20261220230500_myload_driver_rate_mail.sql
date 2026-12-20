-- Private, opt-in copy of a driver's own rate confirmations. No historical backfill.
-- Enrolments are configured separately from source, keyed to verified account identities.
create table rr_lease_private.driver_rate_subscriptions (
  operator_id uuid primary key references public.rr_lease_operators(id) on delete cascade,
  driver_id uuid not null, carrier_id uuid not null, email_hash bytea not null,
  enabled_at timestamptz not null default now()
);
create table rr_lease_private.driver_rate_mail (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null, load_id uuid not null, driver_id uuid not null,
  operator_id uuid not null, sha256 text not null, email_hash bytea not null,
  status text not null default 'queued' check(status in
    ('queued','issued','reading','sending','accepted','cancelled','review')),
  attempts int not null default 0, ticket_hash bytea, provider_id uuid,
  due_at timestamptz not null default now(), created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(load_id,driver_id,sha256)
);
create index driver_rate_due on rr_lease_private.driver_rate_mail(due_at)
  where status in ('queued','issued','reading','sending');
alter table rr_lease_private.driver_rate_subscriptions enable row level security;
alter table rr_lease_private.driver_rate_mail enable row level security;
revoke all on rr_lease_private.driver_rate_subscriptions, rr_lease_private.driver_rate_mail
  from public,anon,authenticated,service_role;

-- The server resolves the recipient. Never route to an email found inside the PDF.
create view rr_lease_private.eligible_driver_rate with (security_invoker=true) as
select d.id document_id, l.id load_id, o.id operator_id, s.driver_id, s.email_hash,
  lower(u.email) recipient, l.load_number, d.sha256, d.revision,
  d.storage_backend,d.storage_path,d.byte_size,d.mime_type
from rr_lease_private.driver_rate_subscriptions s
join public.rr_lease_operators o on o.id=s.operator_id and o.carrier_user_id=s.carrier_id
  and o.driver_user_id=s.driver_id and o.company_archived_at is null and o.workspace_kind='leased'
join auth.users u on u.id=s.driver_id and u.email_confirmed_at is not null
  and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
  and not coalesce(u.is_anonymous,false) and extensions.digest(lower(u.email),'sha256')=s.email_hash
join rr_lease_private.operator_invites i on i.operator_id=o.id and lower(i.email)=lower(u.email)
join auth.users c on c.id=s.carrier_id and lower(c.email)='nartaexpress@hotmail.com'
  and c.deleted_at is null and c.email_confirmed_at is not null
join public.rr_lease_loads l on l.operator_id=o.id and l.load_type='FREIGHT'
  and l.status in ('assigned','picked_up','delivered') and l.cancelled_at is null
join public.rr_lease_documents d on d.load_id=l.id and d.kind='ratecon'
  and d.is_ready and d.is_current and d.operator_visible and d.mime_type='application/pdf'
  and d.storage_backend in ('database','storage') and d.byte_size between 1 and 12582912
where l.broker_name<>'RoadReady Training' and btrim(l.load_number) !~* '^(TEST|DEMO|QA|RR-POD-TEST|RR-POD-LIVE-QA)-'
  and coalesce(l.broker_rules->>'testOnly','false')<>'true'
  and not exists (select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
  and not exists (select from public.rr_lease_mail_events m where m.document_id=d.id and m.rejected_at is not null);
revoke all on rr_lease_private.eligible_driver_rate from public,anon,authenticated,service_role;

-- pg_net only wakes the worker after the importing transaction commits. The
-- minute sweep also recovers lost wakeups and failed reads, never uncertain sends.
create function rr_lease_private.wake_driver_rate_mail(p_job uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare j record; ticket text;
begin
  for j in select * from rr_lease_private.driver_rate_mail
    where status in ('queued','issued','reading','sending') and due_at<=now()
    and (p_job is null or id=p_job) order by due_at limit 5 for update skip locked
  loop
    if j.status='sending' or j.attempts>=5 or j.created_at<now()-interval '2 hours' then
      update rr_lease_private.driver_rate_mail set status='review',ticket_hash=null,updated_at=now() where id=j.id;
      continue;
    end if;
    ticket:=encode(extensions.gen_random_bytes(32),'hex');
    update rr_lease_private.driver_rate_mail set status='issued',ticket_hash=extensions.digest(ticket,'sha256'),
      attempts=attempts+1,due_at=now()+interval '2 minutes',updated_at=now() where id=j.id;
    begin
      perform net.http_post(
        url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-driver-rate-mail',
        body:=jsonb_build_object('job',j.id,'ticket',ticket),timeout_milliseconds:=60000);
    exception when others then
      update rr_lease_private.driver_rate_mail set status='queued',ticket_hash=null,due_at=now()+interval '1 minute'
        where id=j.id;
    end;
  end loop;
end $$;
revoke all on function rr_lease_private.wake_driver_rate_mail(uuid) from public,anon,authenticated,service_role;

create function rr_lease_private.queue_driver_rate_mail()
returns trigger language plpgsql security definer set search_path='' as $$
declare trip uuid; doc uuid; job uuid;
begin
  if tg_table_name='rr_lease_documents' then
    if tg_op='UPDATE' and old.is_ready and old.is_current and old.operator_visible then return new; end if;
    trip:=new.load_id;
    doc:=new.id;
  else
    -- Manual dispatch publishes the document while the load is still staging.
    -- Advancing an existing assignment through pickup/delivery must not resend.
    if tg_op='UPDATE' and old.status<>'staging' and old.operator_id=new.operator_id then return new; end if;
    trip:=new.id;
  end if;
  for job in
    insert into rr_lease_private.driver_rate_mail(document_id,load_id,driver_id,operator_id,sha256,email_hash)
    select document_id,load_id,driver_id,operator_id,sha256,email_hash
    from rr_lease_private.eligible_driver_rate
    where load_id=trip and (doc is null or document_id=doc)
    on conflict(load_id,driver_id,sha256) do nothing returning id
  loop
    perform rr_lease_private.wake_driver_rate_mail(job);
  end loop;
  return new;
exception when others then
  -- A mail outage cannot prevent the driver from receiving the assignment in MyLoad.
  raise warning 'driver rate copy queue unavailable (%)',sqlstate;
  return new;
end $$;
revoke all on function rr_lease_private.queue_driver_rate_mail() from public,anon,authenticated,service_role;
create trigger rr_rate_copy_document after insert or update of is_current,is_ready,operator_visible
on public.rr_lease_documents for each row
when (new.kind='ratecon' and new.is_current and new.is_ready and new.operator_visible)
execute function rr_lease_private.queue_driver_rate_mail();
create trigger rr_rate_copy_load after insert or update of status,operator_id
on public.rr_lease_loads for each row when (new.status in ('assigned','picked_up','delivered'))
execute function rr_lease_private.queue_driver_rate_mail();

-- Only a service request with the matching one-use lease can read the original.
create function rr_lease_private.driver_rate_mail_step(p_id uuid,p_ticket text,p_action text,p_receipt uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j rr_lease_private.driver_rate_mail; src rr_lease_private.eligible_driver_rate; payload text;
begin
  select * into j from rr_lease_private.driver_rate_mail where id=p_id
    and ticket_hash=extensions.digest(p_ticket,'sha256') and due_at>now() for update;
  if not found then return null; end if;
  if (p_action='claim' and j.status='issued') or (p_action='send' and j.status='reading') then
    select * into src from rr_lease_private.eligible_driver_rate
      where document_id=j.document_id and load_id=j.load_id and operator_id=j.operator_id
        and driver_id=j.driver_id and sha256=j.sha256 and email_hash=j.email_hash;
    if not found then
      update rr_lease_private.driver_rate_mail set status='cancelled',ticket_hash=null,updated_at=now() where id=j.id;
      return null;
    end if;
    if p_action='send' then
      update rr_lease_private.driver_rate_mail set status='sending',updated_at=now(),
        due_at=now()+interval '2 minutes' where id=j.id;
      return 'true'::jsonb;
    end if;
    if src.storage_backend='database' then
      select translate(encode(string_agg(bytes,''::bytea order by chunk_index),'base64'),E'\n','')
        into payload from rr_lease_private.document_chunks where document_id=src.document_id;
    end if;
    update rr_lease_private.driver_rate_mail set status='reading',updated_at=now() where id=j.id;
    return jsonb_build_object('recipient',src.recipient,'load',src.load_id,'document',src.document_id,
      'number',src.load_number,'revision',src.revision,'size',src.byte_size,'mime',src.mime_type,
      'sha256',src.sha256,'bytes',payload,'backend',src.storage_backend,'path',src.storage_path);
  elsif j.status='sending' and p_action='accepted' and p_receipt is not null then
    update rr_lease_private.driver_rate_mail set status='accepted',provider_id=p_receipt,ticket_hash=null,updated_at=now()
      where id=j.id;
  elsif j.status in ('reading','sending') and p_action in ('retry','review') then
    update rr_lease_private.driver_rate_mail set
      status=case when p_action='retry' and attempts<5 then 'queued' else 'review' end,
      ticket_hash=null,due_at=now()+interval '1 minute'*j.attempts,updated_at=now() where id=j.id;
  else return null;
  end if;
  return 'true'::jsonb;
end $$;
revoke all on function rr_lease_private.driver_rate_mail_step(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function rr_lease_private.driver_rate_mail_step(uuid,text,text,uuid) to service_role;

create function public.rr_driver_rate_mail_step(p_id uuid,p_ticket text,p_action text,p_receipt uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select rr_lease_private.driver_rate_mail_step(p_id,p_ticket,p_action,p_receipt)
$$;
revoke all on function public.rr_driver_rate_mail_step(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.rr_driver_rate_mail_step(uuid,text,text,uuid) to service_role;
select cron.schedule('rr-driver-rate-mail','* * * * *','select rr_lease_private.wake_driver_rate_mail()');
