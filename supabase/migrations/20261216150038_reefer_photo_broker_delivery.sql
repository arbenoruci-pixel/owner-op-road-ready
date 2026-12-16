-- This queue has its own acknowledgement. The ordinary arrival / BOL receipt
-- is neither a prerequisite nor proof of submitting a reefer photograph.
create table rr_lease_private.reefer_photo_mail (
 document_id uuid primary key references public.rr_lease_documents(id) on delete cascade,
 load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
 carrier_id uuid not null, operator_id uuid not null, actor uuid not null, stop_key text not null,
 request_id uuid not null, load_number text not null, broker text not null, recipient text,
 sha256 text not null, state text not null default 'queued'
   check(state in ('queued','preparing','sending','submitted','review','failed')),
 created_at timestamptz not null default clock_timestamp(), due_at timestamptz not null default now(),
 claim_id uuid, context_hash bytea, attempts int not null default 0, reason text, submitted_at timestamptz,
 provider_id uuid unique, unique(load_id,stop_key,sha256),
 check((state='submitted')=(provider_id is not null and submitted_at is not null))
);
create index reefer_photo_pending on rr_lease_private.reefer_photo_mail(carrier_id,due_at)
 where state in ('queued','preparing','sending');
alter table rr_lease_private.reefer_photo_mail enable row level security;
revoke all on rr_lease_private.reefer_photo_mail from public, anon, authenticated, service_role;

-- The existing one-minute wake remains idle unless there is work to do.
CREATE OR REPLACE FUNCTION rr_lease_private.wake_pod_office_mail()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare carrier uuid:=rr_lease_private.pod_office_mail_carrier(); ticket text;
begin
  if carrier is null then return; end if;
  if not exists (
    select from rr_lease_private.pod_mail_outbox q where q.carrier_user_id=carrier and (
      (q.status in ('pending','retry') and q.available_at<=now()) or (q.status in ('processing','sending') and q.lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.status in ('pending','retry') and a.available_at<=now()) or (a.status in ('processing','sending') and a.lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.broker_status in ('pending','retry') and a.broker_available_at<=now())
      or (a.broker_status in ('processing','sending') and a.broker_lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.facility_status in ('pending','retry') and a.facility_available_at<=now())
      or (a.facility_status in ('processing','sending') and a.facility_lease_until<=now()))
  ) and not exists (
    select 1 from rr_lease_private.reefer_photo_mail q where q.carrier_id=carrier
      and q.state in ('queued','preparing','sending') and q.due_at<=now()
  ) then return; end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  update rr_lease_private.pod_office_mail_transport set ticket_hash=extensions.digest(ticket,'sha256'),
    ticket_expires_at=now()+interval '60 seconds',last_wake_at=now()
    where singleton and carrier_user_id=carrier and (ticket_hash is null or ticket_expires_at<=now());
  if not found then return; end if;
  perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-pod-notice-office',
    body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=60000);
exception when others then
  update rr_lease_private.pod_office_mail_transport set last_wake_error_at=now() where singleton;
end $function$
;

create function rr_lease_private.queue_reefer_photo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.attachment_kind<>'cargo' or lower(new.submitted_name) not in
    ('reefer-temperature-'||new.request_id::text||'.jpg','reefer-temperature-'||new.request_id::text||'.png',
     'reefer-temperature-'||new.request_id::text||'.webp') then return new; end if;
 insert into rr_lease_private.reefer_photo_mail
   (document_id,load_id,carrier_id,operator_id,actor,stop_key,request_id,load_number,broker,recipient,sha256)
 select d.id,l.id,o.carrier_user_id,o.id,new.actor,new.stop_key,new.request_id,l.load_number,
   l.broker_name,rr_lease_private.pickup_bol_recipient(l),d.sha256
 from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
 join public.rr_lease_operators o on o.id=l.operator_id
 join rr_lease_private.pod_office_mail_transport t on t.singleton and t.carrier_user_id=o.carrier_user_id
 where d.id=new.document_id and d.kind='supporting' and d.file_name=new.submitted_name and d.is_ready
   and d.operator_visible and d.storage_backend='database' and d.mime_type in ('image/jpeg','image/webp','image/png')
   and new.actor=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
   and o.company_archived_at is null and l.status in ('assigned','picked_up') and l.cancelled_at is null
   and l.load_type='FREIGHT' and l.load_number!~* '^(TEST|QA|DEMO|RR-POD-(LIVE-)?(QA|TEST))[-_]'
   and coalesce(l.broker_rules->>'testOnly','false')<>'true'
   and not exists(select from rr_lease_private.ratecon_test_loads x where x.load_id=l.id)
   and exists(select from rr_lease_private.route_stops(l) s where s->>'kind'='pickup' and s->>'key'=new.stop_key)
 on conflict do nothing;
 if found then perform rr_lease_private.wake_pod_office_mail(); end if;
 return new;
end $$;
revoke all on function rr_lease_private.queue_reefer_photo() from public,anon,authenticated,service_role;
create trigger rr_queue_reefer_photo after insert on rr_lease_private.pickup_bol_filings
 for each row when (new.attachment_kind='cargo' and new.submitted_name ilike 'Reefer-temperature-%')
 execute function rr_lease_private.queue_reefer_photo();

-- A changed route, driver, classification or address cannot silently redirect a photo.
create function rr_lease_private.reefer_context(q rr_lease_private.reefer_photo_mail) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('load_id',l.id,'load_number',l.load_number,'recipient',q.recipient,'sha256',d.sha256,
   'stop',s,'load',jsonb_build_object('reefer_instructions',l.reefer_instructions,'steps',l.steps,'broker_rules',l.broker_rules))
 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 join public.rr_lease_documents d on d.load_id=l.id and d.id=q.document_id
 join rr_lease_private.pickup_effective_filings f on f.document_id=d.id and f.request_id=q.request_id and f.actor=q.actor
 join rr_lease_private.driver_stop_arrivals a on a.load_id=l.id and a.stop_key=q.stop_key
   and a.kind='pickup' and a.carrier_user_id=q.carrier_id and a.actor=q.actor
 join auth.users u on u.id=q.actor and u.deleted_at is null and u.email_confirmed_at is not null
    and not coalesce(u.is_anonymous,false) and coalesce(u.banned_until<=now(),true)
 cross join lateral rr_lease_private.route_stops(l) s
 where l.id=q.load_id and l.operator_id=q.operator_id and l.load_number=q.load_number and l.broker_name=q.broker
   and o.company_archived_at is null and o.carrier_user_id=q.carrier_id
   and q.carrier_id=rr_lease_private.pod_office_mail_carrier()
   and q.actor=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
   and l.load_type='FREIGHT' and l.status in ('assigned','picked_up') and l.cancelled_at is null
   and s->>'key'=q.stop_key and s->>'kind'='pickup'
   and a.arrived_at>=coalesce(l.arrival_route_changed_at,'-infinity'::timestamptz)
   and a.arrived_at>=coalesce(o.arrival_driver_changed_at,'-infinity'::timestamptz)
   and f.stop_key=q.stop_key and f.attachment_kind='cargo' and f.submitted_name=d.file_name
   and d.kind='supporting' and d.operator_visible and d.is_ready and d.sha256=q.sha256 and d.storage_backend='database'
   and d.byte_size between 1 and 2900000 and d.mime_type in ('image/jpeg','image/png','image/webp')
   and q.recipient=rr_lease_private.pickup_bol_recipient(l)
   and (a.broker_recipient is null or lower(a.broker_recipient)=q.recipient)
   and q.recipient not in ('docs@nartaexpress.com','nartaexpress@hotmail.com',lower(u.email))
   and q.recipient!~'^(no-?reply|do-?not-?reply|mailer-daemon|postmaster)@'
   and not exists(select from rr_lease_private.driver_stop_completions x where x.load_id=l.id and x.stop_key=q.stop_key)
   and not exists(select from rr_lease_private.ratecon_test_loads x where x.load_id=l.id)
   and coalesce(l.broker_rules->>'testOnly','false')<>'true'
 limit 1
$$;
revoke all on function rr_lease_private.reefer_context(rr_lease_private.reefer_photo_mail) from public,anon,authenticated,service_role;

create function public.rr_reefer_photo_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare q rr_lease_private.reefer_photo_mail; ctx jsonb;
begin
 select * into q from rr_lease_private.reefer_photo_mail t
  where t.carrier_id=rr_lease_private.pod_office_mail_carrier() and t.due_at<=clock_timestamp()
    and t.state in ('queued','preparing','sending') order by t.due_at,t.created_at limit 1 for update skip locked;
 if not found then return null; end if;
 if q.state='sending' or q.attempts>=3 or q.created_at<clock_timestamp()-interval '1 hour' then
    update rr_lease_private.reefer_photo_mail set state='review',reason=case when q.state='sending'
      then 'submission_uncertain' else 'check_original' end,claim_id=null where document_id=q.document_id;
    return null;
 end if;
 -- Offline upload and arrival acknowledgements can reach the server out of order.
 if not exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=q.load_id and a.stop_key=q.stop_key) then
   update rr_lease_private.reefer_photo_mail set state='queued',reason='waiting_arrival',
     due_at=clock_timestamp()+interval '30 seconds',claim_id=null where document_id=q.document_id;
   return null;
 end if;
 ctx:=rr_lease_private.reefer_context(q);
 if ctx is null then
    update rr_lease_private.reefer_photo_mail set state='review',reason='verify_pickup_or_recipient',claim_id=null
     where document_id=q.document_id;
    return null;
 end if;
 update rr_lease_private.reefer_photo_mail set state='preparing',claim_id=gen_random_uuid(),reason=null,
    context_hash=sha256(convert_to(ctx::text,'UTF8')),attempts=attempts+1,due_at=clock_timestamp()+interval '90 seconds'
    where document_id=q.document_id returning * into q;
 return ctx||jsonb_build_object('claim_id',q.claim_id,'document_id',q.document_id);
end $$;
revoke all on function public.rr_reefer_photo_claim() from public,anon,authenticated,service_role;
grant execute on function public.rr_reefer_photo_claim() to service_role;

create function public.rr_reefer_photo_file(p_document uuid,p_claim uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('status','ready','backend','database','mime',d.mime_type,'sha256',d.sha256,
  'size',d.byte_size,'name','Reefer-temperature','bytes',(
      select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),chr(10),'')
      from rr_lease_private.document_chunks c where c.document_id=d.id))
 from rr_lease_private.reefer_photo_mail q join public.rr_lease_documents d on d.id=q.document_id
 where q.document_id=p_document and q.claim_id=p_claim and q.state='preparing'
  and q.due_at>clock_timestamp() and rr_lease_private.reefer_context(q) is not null
$$;
revoke all on function public.rr_reefer_photo_file(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_reefer_photo_file(uuid,uuid) to service_role;


-- The same claim may cross the provider boundary only once. Re-read the full
-- context at that boundary, including requirements and the assigned contact.
create function public.rr_reefer_photo_advance(p_document uuid,p_claim uuid,p_action text,p_provider_id uuid default null)
 returns boolean language plpgsql security definer set search_path='' as $$
declare q rr_lease_private.reefer_photo_mail; next_state text; why text; stamp timestamptz:=clock_timestamp();
begin
 select * into q from rr_lease_private.reefer_photo_mail t where t.document_id=p_document
   and t.claim_id=p_claim and t.state in ('preparing','sending') for update;
 if not found then return false; end if;
 if p_action='start' and q.state='preparing' then
   if q.due_at<=clock_timestamp() or q.context_hash is distinct from sha256(convert_to(rr_lease_private.reefer_context(q)::text,'UTF8')) then
     update rr_lease_private.reefer_photo_mail set state='review',claim_id=null,reason='check_original'
        where document_id=q.document_id;
     return false;
   end if;
   update rr_lease_private.reefer_photo_mail set state='sending',due_at=clock_timestamp()+interval '90 seconds'
     where document_id=q.document_id;
   return true;
 elsif p_action='submitted' and q.state='sending' and p_provider_id is not null then
   update rr_lease_private.reefer_photo_mail set state='submitted',submitted_at=stamp,claim_id=null,
     provider_id=p_provider_id,reason=null where document_id=q.document_id;
   return true;
 elsif p_action='review' then
   next_state:='review';
   why:=case q.state when 'sending' then 'submission_uncertain' else 'check_original' end;
 elsif (p_action='retry' and q.state='preparing') or (p_action='rejected_retry' and q.state='sending') then
   next_state:=case when q.attempts<3 then 'queued' else 'failed' end;
   why:=case q.state when 'sending' then 'provider_declined' else 'sender_unavailable' end;
 elsif p_action='failed' and q.state='sending' then
   next_state:='failed'; why:='provider_declined';
 else return false;
 end if;
 update rr_lease_private.reefer_photo_mail set state=next_state,reason=why,claim_id=null,
    due_at=stamp+interval '1 minute'*q.attempts where document_id=q.document_id;
 return true;
end $$;
revoke all on function public.rr_reefer_photo_advance(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_reefer_photo_advance(uuid,uuid,text,uuid) to service_role;

-- Authenticated drivers read their own visible attachments only. Never expose
-- provider credentials, claims, file bytes or unrelated recipients.
create function public.rr_reefer_photo_status(p_load_id uuid,p_stop_key text) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'documentId',q.document_id,'sha256',q.sha256,'submittedAt',q.submitted_at,
  'recipient',case when q.state in ('queued','preparing','sending','submitted') then q.recipient end,
  'status',case when q.state='preparing' then 'queued' else q.state end) order by q.created_at),'[]'::jsonb)
 from rr_lease_private.reefer_photo_mail q
 join public.rr_lease_loads l on l.id=q.load_id and l.operator_id=q.operator_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=q.carrier_id
 join public.rr_lease_documents d on d.id=q.document_id and d.load_id=l.id and d.is_ready and d.operator_visible
 where q.load_id=p_load_id and q.stop_key=p_stop_key and o.company_archived_at is null
   and ((select auth.uid())=o.carrier_user_id or
       (o.workspace_kind='leased' and q.actor=o.driver_user_id and (select auth.uid())=q.actor))
$$;
revoke all on function public.rr_reefer_photo_status(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_reefer_photo_status(uuid,text) to authenticated;
notify pgrst,'reload schema';
