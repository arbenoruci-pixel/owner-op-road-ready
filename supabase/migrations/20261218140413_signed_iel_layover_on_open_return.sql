-- A signed IEL amendment can change pay on an existing return without
-- dispatching freight, approving paperwork, or resolving any exception.
create or replace function rr_dispatch_private.file_return_layover(
 f rr_dispatch_private.rate_mail_files, m rr_dispatch_private.rate_mail_messages,
 r jsonb, encoded text)
returns uuid language plpgsql security invoker set search_path='' as $body$
declare
 num text:=r->>'loadNumber';
 owner_key uuid:=f.owner_id;
 trip public.rr_lease_loads;
 prev public.rr_lease_documents;
 prior_mail rr_dispatch_private.rate_mail_messages;
 driver_label text; assigned_name text;
 net bigint; extra bigint; pairs integer;
 old_route jsonb; revised_route jsonb;
 doc uuid:=gen_random_uuid(); raw bytea; n integer;
begin
 -- All IDs, signatures and times come from the claimed message or existing
 -- records. Never accept a proposed operator, load ID or action from the PDF.
 if owner_key is distinct from m.owner_id or f.message_id is distinct from m.message_id
    or f.filed_document_id is not null or m.scanned_at is null or m.mode<>'strong'
    or m.sender<>'do-not-reply@intxlog.io'
    or coalesce(num,'')!~'^[0-9]{5,12}$'
    or m.subject is distinct from 'IEL PO '||num||' - Revised Rate Confirmation Signed'
    or f.name !~ ('^Carrier_RateCon_PO_'||num||'-[1-9][0-9]*[.]pdf$')
    or r->>'carrier' is distinct from 'Narta Express LLC' or r->>'mc' is distinct from '871792'
    or lower(r->>'broker') is distinct from 'integrity express logistics'
    or coalesce(lower(r->>'brokerEmail'),'')!~'^[a-z0-9._+-]+@intxlog[.]com$'
    or f.sha256 is null or r->>'sha256' is distinct from f.sha256
    or not exists(select from rr_ai_private.control where owner_id=owner_key and enabled)
    or not exists(select from rr_dispatch_private.rate_mail_preflight where owner_id=owner_key
               and file_id=f.id and status='ready_for_reader')
    or exists(select from rr_dispatch_private.rate_mail_files x where x.owner_id=owner_key
          and x.message_id=m.message_id and x.id<>f.id and x.sha256 is distinct from f.sha256
          and x.name <> 'Carrier Info Sheet PO '||num||'.pdf')
    then return null; end if;
 if coalesce(r#>>'{fields,gross_cents}','')!~'^[1-9][0-9]{0,11}$'
    or coalesce(r#>>'{layoverEvidence,flatCents}','')!~'^[1-9][0-9]{0,11}$'
    or coalesce(r#>>'{layoverEvidence,layoverCents}','')!~'^[1-9][0-9]{0,11}$'
    or coalesce(r#>>'{layoverEvidence,offsetPairs}','')!~'^([0-9]|1[0-9])$'
    or jsonb_typeof(r#>'{fields,steps}') is distinct from 'array' then return null; end if;
 net:=(r#>>'{fields,gross_cents}')::bigint;
 extra:=(r#>>'{layoverEvidence,layoverCents}')::bigint;
 pairs:=(r#>>'{layoverEvidence,offsetPairs}')::int;
 if net>100000000000 or net<>(r#>>'{layoverEvidence,flatCents}')::bigint+extra then return null;end if;

 perform rr_lease_private.step2c_lock_carrier(owner_key);
 if (select count(*) from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
       where o.carrier_user_id=owner_key and btrim(l.load_number)=num)<>1 then return null;end if;
 select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
   where o.carrier_user_id=owner_key and o.company_archived_at is null
     and l.load_number=num and lower(btrim(l.broker_name))=lower(r->>'broker')
     and l.load_type='FREIGHT' and l.billing_channel='FIRSTLINE_FACTORED'
     and l.status in ('assigned','picked_up','delivered') and l.cancelled_at is null
     and l.gross_cents=net-extra and l.settlement_id is null
     and coalesce(l.broker_rules->>'testOnly','false')='false'
     for update of l for share of o;
 if not found then return null;end if;

 -- IEL can print a first name alone. Require agreement with the assigned
 -- operator even in this case. "shk"/"sk" are two observed spellings.
 select regexp_replace(lower(btrim(o.driver_name)),'[[:space:]]+',' ','g') into assigned_name
   from public.rr_lease_operators o where o.id=trip.operator_id;
 driver_label:=regexp_replace(lower(btrim(r->>'driverName')),'[[:space:]]+',' ','g');
 if coalesce(length(driver_label),0)<3 or assigned_name is null or
    replace(driver_label,'shk','sk') not in
      (replace(assigned_name,'shk','sk'),replace(split_part(assigned_name,' ',1),'shk','sk')) then return null; end if;
 if nullif(trip.broker_rules->>'brokerEmail','') is not null
   and lower(trip.broker_rules->>'brokerEmail')<>lower(r->>'brokerEmail') then return null; end if;

 perform 1 from rr_lease_private.product_returns t where t.load_id=trip.id
   and t.owner_id=owner_key and t.operator_id=trip.operator_id and t.resolved_at is null for update;
 if not found or not rr_lease_private.product_return_open(trip.id) then return null;end if;
 select d.* into prev from public.rr_lease_documents d join public.rr_lease_mail_events e on e.document_id=d.id
   where d.load_id=trip.id and d.kind='ratecon' and d.is_current and d.is_ready
     and e.carrier_user_id=owner_key and e.load_id=trip.id and e.source_kind='email'
     and e.sha256=d.sha256 and e.sender_email=m.sender and e.rejected_at is null
     and d.created_at<m.received_at and d.sha256<>f.sha256 for update of d;
 if not found or f.name<>'Carrier_RateCon_PO_'||num||'-'||(prev.revision+1)::text||'.pdf' then return null;end if;
 select z.* into prior_mail from rr_dispatch_private.rate_mail_messages z
   join rr_dispatch_private.rate_mail_files x using(owner_id,message_id)
   where x.owner_id=owner_key and x.filed_document_id=prev.id and x.sha256=prev.sha256
    and z.sender=m.sender and z.subject in ('IEL PO '||num||' - Rate Confirmation Signed',
          'IEL PO '||num||' - Revised Rate Confirmation Signed')
   order by z.received_at desc limit 1;
 if not found or prior_mail.received_at>=m.received_at or exists(
    select from rr_dispatch_private.rate_mail_messages z where z.owner_id=owner_key
     and z.message_id<>m.message_id and z.sender=m.sender and z.subject=m.subject and z.received_at>=m.received_at)
    then return null;end if;

 -- Compare every stop in order. Preserve saved steps, driver, references and
 -- proof of delivery. A changed appointment or address needs office review.
 with routes as (
    select 'old' side,s,seq_no from rr_lease_private.route_stops(trip) with ordinality a(s,seq_no)
    union all select 'new',s,seq_no from jsonb_array_elements(r#>'{fields,steps}') with ordinality b(s,seq_no)
     where s?'kind'
 ), normalized as (
    select side,seq_no,s->>'kind' kind,(s->>'at')::timestamptz stamp,
      regexp_replace(regexp_replace(regexp_replace(lower(s->>'address'),'\mavenue\M','ave','g'),
        '\mstreet\M','st','g'),'[^a-z0-9]','','g') addr from routes
 )
 select jsonb_agg(jsonb_build_array(kind,stamp,addr) order by seq_no) filter(where side='old'),
        jsonb_agg(jsonb_build_array(kind,stamp,addr) order by seq_no) filter(where side='new')
   into old_route,revised_route from normalized;
 if old_route is null or jsonb_array_length(old_route)<2 or old_route is distinct from revised_route
    or exists(select from jsonb_array_elements(old_route) a where coalesce(a->>2,'')='' or a->>1 is null)
    then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended(owner_key::text||':invoice:'||upper('NEX-'||num),0));
 perform pg_advisory_xact_lock(hashtextextended(owner_key::text||':'||f.sha256,0));
 if exists(select from public.rr_lease_documents d join public.rr_lease_loads l on d.load_id=l.id
    join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=owner_key and d.sha256=f.sha256)
    or exists(select from public.rr_lease_mail_events where carrier_user_id=owner_key and sha256=f.sha256)
    or exists(select from public.rr_lease_documents where load_id=trip.id and kind='invoice')
    or exists(select from public.rr_lease_factoring where load_id=trip.id)
    or exists(select from rr_lease_private.company_billing_events where load_id=trip.id)
    or exists(select from rr_lease_private.invoice_requests where load_id=trip.id)
    or exists(select from rr_lease_private.company_invoice_drafts where load_id=trip.id)
    or exists(select from rr_lease_private.company_packet_attempts where load_id=trip.id)
    or exists(select from rr_lease_private.company_auto_invoice_jobs where load_id=trip.id)
    or exists(select from rr_lease_private.final_pod_queue where load_id=trip.id and state in ('review','processing','submitted'))
    or exists(select from public.rr_lease_ledger_entries where load_id=trip.id and status<>'VOID')
    or exists(select from rr_lease_private.lumper_rate_approvals where load_id=trip.id)
    or exists(select from rr_lease_private.delivery_lumper_reports where load_id=trip.id and payer not in ('none','broker'))
    or pairs>(select count(*) from rr_lease_private.delivery_lumper_reports where load_id=trip.id and payer='broker')
    then return null;end if;
 if encoded is null or length(encoded)>5592408 then return null;end if;
 raw:=decode(encoded,'base64'); n:=octet_length(raw);
 if n not between 10 and least(4194304,f.byte_size) or substring(raw from 1 for 5)<>'%PDF-'::bytea
   or right(encode(btrim(substring(raw from greatest(1,n-1023)),decode('00090a0c0d20','hex')),'hex'),10)<>'2525454f46'
   or encode(sha256(raw),'hex')<>f.sha256 then return null;end if;
 insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,revision)
 values(doc,trip.id,'ratecon',f.name,'application/pdf',n,f.sha256,'database',
        trip.operator_id::text||'/'||trip.id::text||'/'||doc::text,prev.revision+1);
 for i in 0..((n-1)/49152) loop
   perform public.rr_lease_put_chunk(doc,i,replace(encode(substring(raw from 1+i*49152 for 49152),'base64'),chr(10),''));
 end loop;
 if public.rr_lease_finish_original(doc) is not true then raise exception 'Invalid rate confirmation';end if;
 update public.rr_lease_documents set is_current=false,operator_visible=false where id=prev.id;
 update public.rr_lease_documents set is_current=true,operator_visible=prev.operator_visible where id=doc;
 update public.rr_lease_loads set gross_cents=net where id=trip.id;
 insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,
   sender_email,sha256,verified_for_billing,evidence)
 values(owner_key,trip.id,doc,m.message_id,'email',m.sender,f.sha256,false,
   format('Signed IEL revision %s, PO %s. Prior %s cents + layover %s cents = %s cents. %s offset lumper pairs. Return remains open. Billing approval pending. Source %s.',
    prev.revision+1,num,trip.gross_cents,extra,net,pairs,f.id));
 update rr_lease_private.final_pod_queue set state='held',reason='product_return_open',updated_at=clock_timestamp()
   where load_id=trip.id and state in ('waiting','queued','draft_ready','held');
 if not rr_lease_private.product_return_open(trip.id) or exists(
   select from rr_lease_private.final_pod_queue where load_id=trip.id and state<>'held')
   then raise exception 'Return must remain on hold';end if;
 return doc;
end $body$;
revoke all on function rr_dispatch_private.file_return_layover(rr_dispatch_private.rate_mail_files,rr_dispatch_private.rate_mail_messages,jsonb,text) from public,anon,authenticated,service_role;



-- The paired driver sheet has no carrier pay. Leave its metadata and original
-- intact, but do not buy a separate extraction or create a second rate review.
create or replace function rr_dispatch_private.iel_paired_driver_sheet(f rr_dispatch_private.rate_mail_files)
returns boolean language sql stable security invoker set search_path='' as $sheet$
 select f.name ~ '^Carrier Info Sheet PO [0-9]{5,12}[.]pdf$' and exists(
 select 1 from rr_dispatch_private.rate_mail_messages m
 join rr_dispatch_private.rate_mail_files rate using(owner_id,message_id)
 where m.owner_id=f.owner_id and m.message_id=f.message_id and m.sender='do-not-reply@intxlog.io'
   and m.subject='IEL PO '||substring(f.name from '([0-9]+)[.]pdf$')||' - Revised Rate Confirmation Signed'
   and rate.name ~ ('^Carrier_RateCon_PO_'||substring(f.name from '([0-9]+)[.]pdf$')||'-[1-9][0-9]*[.]pdf$')
   and rate.id<>f.id and rate.sha256 is not null)
$sheet$;
revoke all on function rr_dispatch_private.iel_paired_driver_sheet(rr_dispatch_private.rate_mail_files) from public,anon,authenticated,service_role;


CREATE OR REPLACE FUNCTION public.rr_rate_auto_result(p_lease uuid, p_id uuid, p_ticket text, p_result jsonb, p_base64 text, p_error text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
  a rr_dispatch_private.rate_auto;
  f rr_dispatch_private.rate_mail_files;
  m rr_dispatch_private.rate_mail_messages;
  reason_ text;
  candidates uuid[];
  doc uuid;
  retry_ boolean:=false;
  driver text:=lower(regexp_replace(btrim(coalesce(p_result->>'driverName','')),'[[:space:]]+',' ','g'));
  contact text:=lower(coalesce(p_result->>'brokerEmail',''));
  num text:=btrim(p_result->>'loadNumber');
  summary jsonb;
begin
  if office is null or coalesce(p_ticket,'')!~'^[a-f0-9]{64}$' then return false; end if;
  perform rr_lease_private.step2c_lock_carrier(office);
  select * into f from rr_dispatch_private.rate_mail_files where owner_id=office and id=p_id for update;
  if not found then return false; end if;
  select * into a from rr_dispatch_private.rate_auto
   where file_id=f.id and owner_id=office and sha=f.sha256 and lease_id=p_lease
     and ticket_hash=extensions.digest(p_ticket,'sha256') and state='reading'
     and expires_at>clock_timestamp() for update;
  if not found then return false; end if;
  select * into strict m from rr_dispatch_private.rate_mail_messages
    where owner_id=office and message_id=f.message_id;
  if f.filed_document_id is not null then
    doc:=f.filed_document_id;
  elsif p_error is not null then
    reason_:=case when p_error~'^(rate_review|retry)_[a-z0-9_]{1,40}$' then p_error else 'rate_review_failed' end;
    retry_:=reason_ like 'retry_%' and a.attempts<3 and (a.consumed_at is null or reason_='retry_budget');
  elsif a.consumed_at is null or p_result->>'sha256' is distinct from f.sha256
     or coalesce(p_result->>'carrier','')<>'Narta Express LLC' or coalesce(p_result->>'mc','871792')<>'871792'
     or jsonb_typeof(p_result->'fields') is distinct from 'object' or coalesce(num,'')=''
     or coalesce(p_result->>'broker','')='' or octet_length(p_result::text)>65536
     or p_base64 is null or octet_length(p_base64)>5592408 then
    reason_:='rate_review_response';
  else
    summary:=jsonb_build_object('loadNumber',num,'broker',p_result->>'broker','driverName',p_result->>'driverName',
      'gross_cents',p_result#>'{fields,gross_cents}','pickup_address',p_result#>>'{fields,pickup_address}',
      'delivery_address',p_result#>>'{fields,delivery_address}','brokerEmail',p_result->>'brokerEmail',
      'brokerPhone',p_result->>'brokerPhone','fields',p_result->'fields');
    select array_agg(o.id) into candidates from public.rr_lease_operators o
      where o.carrier_user_id=office and o.company_archived_at is null
      and (o.workspace_kind='carrier' or (o.workspace_kind='leased' and o.driver_user_id is not null))
      and driver like '% %' and lower(regexp_replace(btrim(o.driver_name),'[[:space:]]+',' ','g'))=driver;
    -- Revisions never fall through to new assignment, even if the PDF
    -- says only "Rate Confirmation" and the signed subject carries the revision.
    if p_result ? 'revision' or m.subject ~* '^IEL PO [0-9]+ - Revised Rate Confirmation Signed$' then
      begin
        doc:=rr_dispatch_private.file_return_layover(f,m,p_result,p_base64);
        if doc is null then reason_:='revised_or_cancelled';end if;
      exception when others then reason_:='revised_or_cancelled';
      end;
    elsif exists(select 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
          where o.carrier_user_id=office and lower(btrim(l.load_number))=lower(num)) then
      reason_:='existing_load';
    elsif (m.subject||' '||f.name) ~* '(^|[^a-z])(revis(ed|ion)|correct(ed|ion)|amended|updated?|cancell?ed|cancellation|void|unassigned|offer|quote|bid)([^a-z]|$)' then
      reason_:='revised_or_cancelled';
    elsif coalesce(cardinality(candidates),0)<>1 then
      reason_:='driver_unclear';
    elsif not exists(select from rr_ai_private.control c where c.owner_id=office and c.enabled) then
      reason_:='control_paused';
    -- Never create a new outbound contact solely on the strength of AI output.
    -- IEL uses intxlog.io for signed originals and intxlog.com for dispatch.
    elsif contact!~'^[^@[:space:]]+@[^@[:space:]]+\.[a-z]+$' or not (
      lower(m.sender)=contact or
      (split_part(lower(m.sender),'@',2)=split_part(contact,'@',2)
       and split_part(contact,'@',2)!~'^(gmail|outlook|hotmail|live|yahoo|aol|icloud|msn|protonmail|proton)\.com$') or
      (lower(m.sender)='do-not-reply@intxlog.io' and split_part(contact,'@',2)='intxlog.com')
    ) then reason_:='broker_contact';
    elsif exists(select from rr_dispatch_private.rate_mail_files b
           where b.owner_id=office and b.message_id=f.message_id and b.id<>f.id and b.sha256 is distinct from f.sha256
             and b.name!~* '(carrier[ _-]+info|instructions)') then reason_:='multiple_files';
    else
      -- One subtransaction. Any failure rolls back the staging row, original,
      -- driver notification and evidence together, and retains a review card.
      begin
        doc:=rr_dispatch_private.file_auto_rate(f,m,candidates[1],p_result,p_base64);
      exception when unique_violation then reason_:='existing_load';
        when others then reason_:='rate_review_assignment';
      end;
    end if;
  end if;
  if doc is not null then
    update rr_dispatch_private.rate_mail_files set filed_document_id=doc
      where owner_id=office and sha256=f.sha256 and filed_document_id is null;
  end if;
  update rr_dispatch_private.rate_auto set
    state=case when doc is not null then 'assigned' when retry_ then 'retry' else 'review' end,
    reason=reason_, extracted=case when doc is null then summary end,
    ticket_hash=null,expires_at=null,updated_at=clock_timestamp(),
    next_attempt=case when retry_ then clock_timestamp()+interval '10 minutes' end
  where file_id=p_id;
  return true;
end $function$;

CREATE OR REPLACE FUNCTION public.rr_rate_auto_claim(p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
  f rr_dispatch_private.rate_mail_files;
  ticket text;
begin
  if office is null then return null; end if;
  -- A timed-out paid read is never charged a second time.
  update rr_dispatch_private.rate_auto a
     set state=case when consumed_at is null and attempts<3 then 'retry' else 'review' end,
         reason='read_timeout', ticket_hash=null, next_attempt=clock_timestamp(),updated_at=clock_timestamp()
   where a.owner_id=office and state='reading' and expires_at<=clock_timestamp();
  if rr_ai_private.budget_allows(office) is not true then return null; end if;
  select x.* into f from rr_dispatch_private.rate_mail_files x
    join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
    join rr_dispatch_private.rate_auto_start start_ on start_.owner_id=x.owner_id
    join rr_dispatch_private.rate_mail_preflight p on p.file_id=x.id and p.owner_id=x.owner_id
    left join rr_dispatch_private.rate_auto a on a.owner_id=x.owner_id and a.sha=x.sha256
  where x.owner_id=office and m.received_at>=start_.enabled_at and x.filed_document_id is null
    and not rr_dispatch_private.iel_paired_driver_sheet(x)
    and p.status='ready_for_reader' and x.sha256 is not null and x.byte_size<=4194304
    and (a.file_id is null or (a.file_id=x.id and a.state='retry' and a.attempts<3 and a.next_attempt<=clock_timestamp()))
    and not exists(select 1 from rr_dispatch_private.rate_auto j where j.lease_id=p_lease)
  order by m.received_at,x.id limit 1 for update of x skip locked;
  if not found then return null; end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  insert into rr_dispatch_private.rate_auto as q(file_id,owner_id,sha,state,lease_id,ticket_hash,expires_at)
    values(f.id,office,f.sha256,'reading',p_lease,extensions.digest(ticket,'sha256'),clock_timestamp()+interval '120 seconds')
    on conflict(owner_id,sha) do update set state='reading',attempts=q.attempts+1,lease_id=p_lease,
      ticket_hash=excluded.ticket_hash,expires_at=excluded.expires_at,consumed_at=null,reason=null,next_attempt=null,updated_at=clock_timestamp()
    where q.file_id=f.id and q.state='retry' and q.attempts<3;
  if not found then return null; end if;
  return jsonb_build_object('id',f.id,'messageId',f.message_id,'attachmentId',f.attachment_id,
    'name',f.name,'size',f.byte_size,'sha256',f.sha256,'ticket',ticket);
end $function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.rate_mail_inbox()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.layout_owner(false); rows_ jsonb; pending_ int; total_ int; review_ int;
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows_ from (
    select f.id,f.name,f.byte_size as size,m.subject,m.sender,m.received_at as "receivedAt",
        a.state as "autoState", a.reason, a.extracted
    from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
    left join rr_dispatch_private.rate_auto a on a.owner_id=f.owner_id and a.file_id=f.id
    where f.owner_id=office and f.filed_document_id is null
      and not rr_dispatch_private.iel_paired_driver_sheet(f)
    order by (a.state='review') desc nulls last,m.received_at desc,f.id limit 50
  ) x;
  select count(*) into pending_ from rr_dispatch_private.rate_mail_messages where owner_id=office and scanned_at is null;
  select count(*),count(*) filter(where a.state='review') into total_,review_ from rr_dispatch_private.rate_mail_files f
    left join rr_dispatch_private.rate_auto a on a.owner_id=f.owner_id and a.file_id=f.id
    where f.owner_id=office and f.filed_document_id is null
      and not rr_dispatch_private.iel_paired_driver_sheet(f);
  return jsonb_build_object('files',rows_,'pendingMessages',pending_,'total',total_,'reviewCount',review_,
    'enabled',coalesce(rr_dispatch_private.broker_watch_owner()=office,false));
end $function$;

revoke all on function public.rr_rate_auto_result(uuid,uuid,text,jsonb,text,text), public.rr_rate_auto_claim(uuid) from public,anon,authenticated;
grant execute on function public.rr_rate_auto_result(uuid,uuid,text,jsonb,text,text), public.rr_rate_auto_claim(uuid) to service_role;
