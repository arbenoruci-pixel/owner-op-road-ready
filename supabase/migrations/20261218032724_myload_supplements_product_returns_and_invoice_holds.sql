-- Keep post-Finish evidence separate from the reviewed POD and broker packets.
-- The original remains visible through the existing driver and office RLS.
create table rr_lease_private.load_supplements (
  document_id uuid primary key references public.rr_lease_documents(id),
  actor uuid not null,
  category text not null check (category in ('photo','pod','document','return_photo')),
  created_at timestamptz not null default clock_timestamp()
);
alter table rr_lease_private.load_supplements enable row level security;
revoke all on rr_lease_private.load_supplements from public, anon, authenticated, service_role;

create function public.rr_add_load_supplement(
  p_load_id uuid, p_category text, p_file_name text, p_mime text, p_base64 text, p_sha256 text
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  l public.rr_lease_loads;
  carrier uuid;
  d public.rr_lease_documents;
  raw bytea;
  doc_id uuid;
  route jsonb;
  prefix text := case p_category when 'photo' then 'Photo' when 'pod' then 'Additional POD'
    when 'document' then 'Document' when 'return_photo' then 'Return photo' end;
begin
  if actor_id is null then raise insufficient_privilege; end if;
  if prefix is null or p_file_name is null or length(btrim(p_file_name)) not between 1 and 255
    or p_file_name ~ '[[:cntrl:]/\\]' or p_mime is null
    or p_mime not in ('application/pdf','image/jpeg','image/png','image/webp')
    or (p_category in ('photo','return_photo') and p_mime='application/pdf')
    or p_base64 is null or length(p_base64) not between 4 and 3866668
    or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid load attachment' using errcode='22023';
  end if;
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.load_type='FREIGHT' and src.cancelled_at is null
      and src.status in ('assigned','picked_up','delivered','closed') and op.company_archived_at is null
      and actor_id=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned freight unavailable'; end if;
  -- A driver can finish all deliveries before dispatch changes the load status.
  if p_category <> 'return_photo' and l.status in ('assigned','picked_up') then
    route := public.rr_lease_driver_route(l.id);
    if not exists (select from jsonb_array_elements(route) s where s->>'kind'='delivery')
      or exists (select from jsonb_array_elements(route) s where s->>'doneAt' is null and
        (s->>'terminalWorkflow'='true' or (s->>'kind'='delivery' and jsonb_array_length(s->'pods')=0
          and not ((l.pod_received_at is not null or l.final_pod_id is not null)
            and (select count(*) from jsonb_array_elements(route) x where x->>'kind'='delivery')=1)))) then
      raise exception 'Finish the delivery first' using errcode='55000';
    end if;
  end if;
  raw := decode(p_base64,'base64');
  if octet_length(raw) not between 1 and 2900000 or encode(sha256(raw),'hex') <> p_sha256
    or not rr_lease_private.step2b_magic(raw,p_mime) then
    raise exception 'File type or checksum mismatch' using errcode='22023';
  end if;
  select carrier_user_id into strict carrier from public.rr_lease_operators where id=l.operator_id;
  perform pg_advisory_xact_lock(hashtextextended(carrier::text||':'||p_sha256,0));
  -- Match pickup filing safeguards. Retry only the same verified attachment.
  if exists (select from public.rr_lease_documents known join public.rr_lease_loads kl on kl.id=known.load_id
    join public.rr_lease_operators ko on ko.id=kl.operator_id
    where ko.carrier_user_id=carrier and known.sha256=p_sha256 and (known.load_id<>l.id or known.kind<>'supporting')) then
    raise exception 'Already filed elsewhere' using errcode='23505';
  end if;
  select * into d from public.rr_lease_documents where load_id=l.id and kind='supporting' and sha256=p_sha256 for share;
  if found then
    if not d.is_ready or not d.operator_visible or d.mime_type<>p_mime or
      not exists (select from rr_lease_private.load_supplements s where s.document_id=d.id and s.category=p_category and s.actor=actor_id) then
      raise exception 'Already filed elsewhere' using errcode='23505';
    end if;
  else
    doc_id := gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,operator_visible)
      values(doc_id,l.id,'supporting',prefix||' - '||right(btrim(p_file_name),252-length(prefix)),p_mime,octet_length(raw),
        p_sha256,'database',l.operator_id::text||'/'||l.id::text||'/'||doc_id::text,true,true) returning * into d;
    insert into rr_lease_private.document_chunks(document_id,chunk_index,bytes)
      select d.id,n,substring(raw from n*49152+1 for 49152) from generate_series(0,d.chunk_count-1) n;
    insert into rr_lease_private.load_supplements(document_id,actor,category) values(d.id,actor_id,p_category);
  end if;
  return jsonb_build_object('id',d.id,'load_id',d.load_id,'category',p_category,'sha256',d.sha256);
end
$$;
revoke all on function public.rr_add_load_supplement(uuid,text,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_add_load_supplement(uuid,text,text,text,text,text) to authenticated;
-- Reporting a return is independent of both proof of delivery and trailer return.
create table rr_lease_private.product_returns(
 id uuid primary key default gen_random_uuid(),
 load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
 operator_id uuid not null, owner_id uuid not null, actor uuid not null, request_id uuid not null,
 load_number text not null, broker text, recipient text, stop_key text not null, delivery text,
 note text not null, photos uuid[] not null default '{}', expected int not null check(expected between 0 and 8),
 reported_at timestamptz not null default clock_timestamp(),
 resolved_at timestamptz, resolved_by uuid, resolution text,
 state text not null check(state in ('queued','preparing','sending','submitted','review','cancelled')),
 due_at timestamptz not null, claim_id uuid, attempts int not null default 0,
 provider_id uuid unique, submitted_at timestamptz, unique(actor,request_id)
);
alter table rr_lease_private.product_returns enable row level security;
revoke all on rr_lease_private.product_returns from public,anon,authenticated,service_role;
create unique index product_return_active on rr_lease_private.product_returns(load_id,stop_key) where resolved_at is null;
create index product_return_due on rr_lease_private.product_returns(due_at) where state in ('queued','preparing','sending');

create function rr_lease_private.product_return_open(p_load_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from rr_lease_private.product_returns where load_id=p_load_id and resolved_at is null)
$$;
revoke all on function rr_lease_private.product_return_open(uuid) from public,anon,authenticated,service_role;

create function public.rr_product_returns(p_load_id uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'load_id',r.load_id,'load_number',r.load_number,
   'delivery',r.delivery,'stop_key',r.stop_key,'note',r.note,'photos',r.photos,'expected',r.expected,
   'state',r.state,'reported_at',r.reported_at,'resolved_at',r.resolved_at)
   order by r.reported_at desc),'[]'::jsonb)
 from rr_lease_private.product_returns r join public.rr_lease_loads l on l.id=r.load_id
 join public.rr_lease_operators o on o.id=l.operator_id
 where (p_load_id is null and r.resolved_at is null or r.load_id=p_load_id)
 and o.carrier_user_id=r.owner_id and
 (rr_lease_private.company_access(r.owner_id,auth.uid()) or
   (p_load_id=r.load_id and o.id=r.operator_id and o.driver_user_id=auth.uid() and o.company_archived_at is null
    and o.workspace_kind='leased' and l.status in ('assigned','picked_up','delivered','closed')))
$$;

create function public.rr_report_product_return(p_load_id uuid,p_request_id uuid,p_stop_key text,p_note text,p_expected int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 l public.rr_lease_loads; o public.rr_lease_operators; r rr_lease_private.product_returns;
 stop jsonb; recipient_ text; actor_ uuid:=auth.uid();
begin
 select op.* into o from public.rr_lease_loads x join public.rr_lease_operators op on x.operator_id=op.id
 where x.id=p_load_id and op.company_archived_at is null and op.carrier_user_id=(select carrier_user_id from rr_lease_private.pod_office_mail_transport where singleton)
 and actor_=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end;
 if not found then raise exception 'Assigned driver required' using errcode='42501';end if;
 perform rr_lease_private.step2c_lock_carrier(o.carrier_user_id);
 perform from public.rr_lease_operators op where op.id=o.id and op.company_archived_at is null and op.carrier_user_id=o.carrier_user_id
   and actor_=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end for update;
 if not found then raise exception 'Assignment changed';end if;
 select * into l from public.rr_lease_loads where id=p_load_id and operator_id=o.id
   and load_type='FREIGHT' and status in ('assigned','picked_up','delivered','closed') and cancelled_at is null
   and load_number !~* '^(TEST|QA|DEMO|RR-POD-(LIVE-)?(QA|TEST))[-_]' and coalesce(broker_rules->>'testOnly','false')<>'true'
   and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=p_load_id) for update;
 if not found or p_request_id is null or p_expected is null or p_expected not between 0 and 8
   or length(coalesce(p_note,''))>500 then raise exception 'Invalid return';end if;
 select s into stop from rr_lease_private.route_stops(l) with ordinality as x(s,n)
   where s->>'kind'='delivery' and (p_stop_key is null or s->>'key'=p_stop_key) order by n desc limit 1;
 if stop is null and (p_stop_key is not null or l.status in ('assigned','picked_up')) then raise exception 'Delivery changed';end if;
 select * into r from rr_lease_private.product_returns
   where load_id=l.id and ((actor=actor_ and request_id=p_request_id) or
     (resolved_at is null and stop_key=coalesce(stop->>'key','delivery'))) order by reported_at desc limit 1;
 if not found then
   recipient_:=rr_lease_private.pickup_bol_recipient(l);
   insert into rr_lease_private.product_returns(load_id,operator_id,owner_id,actor,request_id,load_number,broker,recipient,
     stop_key,delivery,note,expected,state,due_at)
   values(l.id,o.id,o.carrier_user_id,actor_,p_request_id,l.load_number,l.broker_name,recipient_,
     coalesce(stop->>'key','delivery'),stop->>'number',btrim(regexp_replace(coalesce(p_note,''),'[[:cntrl:]]',' ','g')),p_expected,
     case when recipient_ is null then 'review' else 'queued' end,
     now()+case when p_expected>0 then interval '2 minutes' else interval '0' end)
   returning * into r;
   if p_expected=0 then perform rr_lease_private.wake_pod_office_mail();end if;
 end if;
 return jsonb_build_object('id',r.id,'state',r.state,'resolved_at',r.resolved_at,'own_request',r.actor=actor_ and r.request_id=p_request_id);
end $$;

-- Photos may arrive later or fail. Never defer the hold or require a photo to send.
create function public.rr_product_return_photos(p_id uuid,p_documents uuid[]) returns boolean
language plpgsql security definer set search_path='' as $$
declare r rr_lease_private.product_returns;
begin
 select * into r from rr_lease_private.product_returns where id=p_id and actor=auth.uid() and resolved_at is null
   and state in ('queued','review') and claim_id is null for update;
 if not found or p_documents is null or cardinality(p_documents)>r.expected or cardinality(r.photos)>0 then return false;end if;
 if (select count(*) from public.rr_lease_documents d join rr_lease_private.load_supplements s on s.document_id=d.id
   where d.id=any(p_documents) and d.load_id=r.load_id and s.actor=r.actor and s.category='return_photo'
   and s.created_at>=r.reported_at and d.is_ready and d.operator_visible and d.kind='supporting'
   and d.storage_backend='database' and d.mime_type in ('image/jpeg','image/png','image/webp')
   and d.byte_size between 1 and 2900000)<>cardinality(p_documents) then raise exception 'Invalid return photo';end if;
 update rr_lease_private.product_returns set photos=p_documents,due_at=now() where id=r.id;
 perform rr_lease_private.wake_pod_office_mail();
 return true;
end $$;

create function public.rr_resolve_product_return(p_id uuid,p_resolution text) returns boolean
language plpgsql security definer set search_path='' as $$
declare r rr_lease_private.product_returns;
begin
 select * into r from rr_lease_private.product_returns where id=p_id and rr_lease_private.company_access(owner_id,auth.uid());
 if not found or coalesce(length(btrim(p_resolution)),0) not between 1 and 500 then raise exception 'Office resolution required';end if;
 perform rr_lease_private.step2c_lock_carrier(r.owner_id);
 perform from public.rr_lease_loads where id=r.load_id for update;
 update rr_lease_private.product_returns set resolved_at=clock_timestamp(),resolved_by=auth.uid(),resolution=btrim(p_resolution),
   state=case when state in ('queued','preparing') then 'cancelled' else state end
 where id=p_id and resolved_at is null;
 return found;
end $$;
revoke all on function public.rr_product_returns(uuid), public.rr_report_product_return(uuid,uuid,text,text,int),
 public.rr_product_return_photos(uuid,uuid[]),public.rr_resolve_product_return(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_product_returns(uuid), public.rr_report_product_return(uuid,uuid,text,text,int),
 public.rr_product_return_photos(uuid,uuid[]),public.rr_resolve_product_return(uuid,text) to authenticated;
-- Use the existing ticket-authenticated minute sweep, including when the phone closes.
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
  ) and not exists (select from rr_lease_private.product_returns r where r.owner_id=carrier
    and r.state in ('queued','preparing','sending') and r.due_at<=now()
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

create function rr_lease_private.return_mail_valid(r rr_lease_private.product_returns) returns boolean
language sql stable set search_path='' as $$
 select exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  join auth.users u on u.id=r.actor and u.deleted_at is null and u.email_confirmed_at is not null
    and not coalesce(u.is_anonymous,false) and coalesce(u.banned_until<=now(),true)
  where l.id=r.load_id and l.load_number=r.load_number and l.broker_name=r.broker
    and l.operator_id=r.operator_id and o.carrier_user_id=r.owner_id and o.company_archived_at is null
    and r.owner_id=rr_lease_private.pod_office_mail_carrier() and r.resolved_at is null
    and r.actor=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
    and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed') and l.cancelled_at is null
    and r.recipient=rr_lease_private.pickup_bol_recipient(l) and coalesce(l.broker_rules->>'testOnly','false')<>'true'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
    and (r.stop_key='delivery' or exists(select from rr_lease_private.route_stops(l) s where s->>'kind'='delivery' and s->>'key'=r.stop_key)))
$$;
revoke all on function rr_lease_private.return_mail_valid(rr_lease_private.product_returns) from public,anon,authenticated,service_role;

create function public.rr_return_notice_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare r rr_lease_private.product_returns;
begin
 select * into r from rr_lease_private.product_returns where state in ('queued','preparing','sending') and due_at<=now()
 order by due_at limit 1 for update skip locked;
 if not found then return null;end if;
 if r.state='sending' or r.attempts>=4 or not rr_lease_private.return_mail_valid(r) then
  update rr_lease_private.product_returns set state='review' where id=r.id;return null;
 end if;
 update rr_lease_private.product_returns set state='preparing',claim_id=gen_random_uuid(),attempts=attempts+1,
   due_at=now()+interval '3 minutes' where id=r.id returning * into r;
 return jsonb_build_object('id',r.id,'claim_id',r.claim_id,'load_id',r.load_id,'load_number',r.load_number,
   'recipient',r.recipient,'note',r.note,'delivery',r.delivery,'photos',r.photos,
   'closed',exists(select from public.rr_lease_loads where id=r.load_id and status='closed'));
end $$;

create function public.rr_return_notice_file(p_claim uuid,p_document uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('status','ready','backend','database','mime',d.mime_type,'size',d.byte_size,'sha256',d.sha256,
 'bytes',(select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
   from rr_lease_private.document_chunks c where c.document_id=d.id))
 from rr_lease_private.product_returns r join public.rr_lease_documents d on d.load_id=r.load_id and d.id=any(r.photos)
 join rr_lease_private.load_supplements s on s.document_id=d.id and s.actor=r.actor and s.category='return_photo'
 where d.id=p_document and r.claim_id=p_claim and r.state='preparing' and r.due_at>now() and rr_lease_private.return_mail_valid(r)
  and d.operator_visible and d.is_ready and d.kind='supporting' and d.storage_backend='database'
  and d.mime_type in ('image/jpeg','image/png','image/webp') and d.byte_size between 1 and 2900000
$$;

create function public.rr_return_notice_advance(p_claim uuid,p_action text,p_provider uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare r rr_lease_private.product_returns;
begin
 select * into r from rr_lease_private.product_returns where claim_id=p_claim and state in ('preparing','sending') for update;
 if not found then return false;end if;
 if p_action='start' and r.state='preparing' and r.due_at>now() and rr_lease_private.return_mail_valid(r) then
   update rr_lease_private.product_returns set state='sending',due_at=now()+interval '3 minutes' where id=r.id;
 elsif p_action='submitted' and r.state='sending' and p_provider is not null then
   update rr_lease_private.product_returns set state='submitted',provider_id=p_provider,submitted_at=clock_timestamp() where id=r.id;
 elsif ((p_action='retry' and r.state='preparing') or (p_action='rejected' and r.state='sending')) and r.resolved_at is null and r.attempts<4 then
   update rr_lease_private.product_returns set state='queued',claim_id=null,due_at=now()+r.attempts*interval '1 minute' where id=r.id;
 else
   update rr_lease_private.product_returns set state='review' where id=r.id;return false;
 end if;
 return true;
end $$;
revoke all on function public.rr_return_notice_claim(),public.rr_return_notice_file(uuid,uuid),
 public.rr_return_notice_advance(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_return_notice_claim(),public.rr_return_notice_file(uuid,uuid),
 public.rr_return_notice_advance(uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
-- A return stops billing, never driver stop completion, POD approval, or
-- reconciliation of a submission already made. Leave the 15-minute timer,
-- signed source evidence, other holds and approved queue entries intact.
-- An open return can span more than one delivery on the same load.
--
-- Keep existing authenticated/worker grants, company checks and the pinned
-- draft projection. Extend the installed routines at their load locks or
-- authorization checks. Fail the entire migration on an unexpected version.
do $migration$
declare
  change record;
  body text;
begin
  if to_regprocedure('rr_lease_private.product_return_open(uuid)') is null then
    raise exception 'Install product returns before invoice guards';
  end if;

  for change in select * from (values
    ('rr_lease_private.run_final_pods()',
     $at$and due<=now() order by due limit 5$at$,
     $new$and due<=now() and not rr_lease_private.product_return_open(load_id) order by due limit 5$new$),
    ('rr_lease_private.process_final_pod(uuid)',
     $at$select * into l from public.rr_lease_loads where id=k for update;$at$,
     $new$select * into l from public.rr_lease_loads where id=k for update;
 if rr_lease_private.product_return_open(k) then return 'skip';end if;$new$),
    -- Keep the old job intact and avoid starving another eligible load.
    ('public.rr_company_auto_invoice_next(uuid)',
     $at$and packet_claim_id is null order by reviewed_at$at$,
     $new$and packet_claim_id is null and not rr_lease_private.product_return_open(load_id) order by reviewed_at$new$),
    ('public.rr_company_auto_invoice_next(uuid)',
     $at$perform 1 from public.rr_lease_loads where id=j.load_id for update;$at$,
     $new$perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if rr_lease_private.product_return_open(j.load_id) then return null;end if;$new$),

    -- A report can arrive while the worker is rendering a PDF. Withdraw
    -- this unsubmitted preparation without invalidating the existing review.
    ('public.rr_company_auto_invoice_ready(uuid,uuid,jsonb,text)',
     $at$perform 1 from public.rr_lease_loads where id=j.load_id for update;$at$,
     $new$perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if rr_lease_private.product_return_open(j.load_id) then
   update rr_lease_private.company_auto_invoice_jobs set status='pending',claim_lease=null,
     claimed_at=null,updated_at=clock_timestamp() where id=j.id;
   return 'stale';
 end if;$new$),
    ('public.rr_company_auto_invoice_send_claim(uuid,uuid,jsonb)',
     $at$perform 1 from public.rr_lease_loads where id=j.load_id for update;$at$,
     $new$perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if rr_lease_private.product_return_open(j.load_id) then return '{"status":"held"}';end if;$new$),
    ('public.rr_company_auto_invoice_review(uuid,jsonb,jsonb,boolean)',
     $at$perform 1 from public.rr_lease_loads where id=p_load_id for update;$at$,
     $new$perform 1 from public.rr_lease_loads where id=p_load_id for update;
 if rr_lease_private.product_return_open(p_load_id) then
   return '{"status":"held","blocking_reasons":["product_return_open"]}';
 end if;$new$),
    ('public.rr_company_auto_invoice_status(uuid)',
     $at$'claim_id',case when is_owner then j.packet_claim_id end) item$at$,
     $new$'claim_id',case when is_owner then j.packet_claim_id end) ||
     case when rr_lease_private.product_return_open(l.id) then
       jsonb_build_object('manual_allowed',false,'can_review',false,'product_return_open',true) ||
       case when a.status='accepted' or j.status in ('sending','submitted','review') then '{}'::jsonb
         else '{"status":"held","blocking_reasons":["product_return_open"]}'::jsonb end
     else '{}'::jsonb end item$new$),

    -- Shared manual / automatic authorization and final pre-provider
    -- archive. Keep already submitted packets readable and reconcilable.
    ('public.rr_company_packet_claim(uuid,uuid,jsonb)',
     $at$inv:='NEX-'||trip.load_number;$at$,
     $new$if rr_lease_private.product_return_open(trip.id) then return '{"status":"stale","reason":"product_return_open"}';end if;
  inv:='NEX-'||trip.load_number;$new$),
    ('public.rr_company_packet_store(uuid,uuid,uuid,text)',
     $at$if job.status='accepted' and not exists($at$,
     $new$if job.status='sending' and rr_lease_private.product_return_open(p_load_id) then return false;end if;
  if job.status='accepted' and not exists($new$),
    ('public.rr_company_invoice_draft_claim(uuid,uuid,text,jsonb,jsonb)',
     $at$status_:=rr_lease_private.invoice_draft_check($at$,
     $new$if rr_lease_private.product_return_open(p_load_id) then return '{"status":"stale","reason":"product_return_open"}';end if;
  status_:=rr_lease_private.invoice_draft_check($new$),
    -- Both saved-domain resends and Outlook draft recovery check this
    -- context against the assigned load after locking it for a new claim.
    ('rr_lease_private.invoice_resend_context(uuid,uuid,uuid,integer,text,boolean)',
     $at$select * into b from rr_lease_private.current_company_billing$at$,
     $new$if rr_lease_private.product_return_open(p_load_id) then return '{"status":"stale","reason":"product_return_open"}';end if;
  select * into b from rr_lease_private.current_company_billing$new$),
    ('public.rr_company_mark_billing(uuid,text,integer,text)',
     $at$if before_status='none' then$at$,
     $new$if before_status='none' then
    if rr_lease_private.product_return_open(trip.id) then raise exception 'Resolve the product return before invoicing';end if;$new$),
    ('rr_lease_private.invoice_request_context(uuid,uuid)',
     $at$return original;$at$,
     $new$if original->>'status' in ('eligible','retry') and rr_lease_private.product_return_open(p_load_id) then
    return '{"status":"ineligible","reason":"product_return_open"}';
  end if;
  return original;$new$)
  ) as edits(signature,anchor,replacement)
  loop
    body:=pg_get_functiondef(change.signature::regprocedure);
    if body is null or cardinality(string_to_array(body,change.anchor))<>2
       or strpos(body,change.replacement)>0 then
      raise exception 'Unexpected invoice guard source for %',change.signature;
    end if;
    execute replace(body,change.anchor,change.replacement);
  end loop;
end $migration$;

-- Legacy factoring and request retries can issue a replacement claim ID
-- without using the company packet RPC. Only guard new send boundaries.
create function rr_lease_private.check_return_before_claim() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
  perform 1 from public.rr_lease_loads where id=new.load_id for update;
  if rr_lease_private.product_return_open(new.load_id) then
    raise exception 'Resolve the product return before invoicing';
  end if;
  return new;
end $fn$;
revoke all on function rr_lease_private.check_return_before_claim() from public,anon,authenticated,service_role;
create trigger product_return_factoring_guard before insert or update of claim_id
  on public.rr_lease_factoring for each row execute function rr_lease_private.check_return_before_claim();
create trigger product_return_request_guard before insert or update of claim_id
  on rr_lease_private.invoice_requests for each row execute function rr_lease_private.check_return_before_claim();
