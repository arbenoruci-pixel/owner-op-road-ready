-- Discoveries are existing Outlook locators; no new mailbox grants, cron, or email sends.
-- Limit the rollout to the connected carrier and new messages. Past PDFs stay in manual review.
create table rr_dispatch_private.rate_auto_start (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  enabled_at timestamptz not null default clock_timestamp()
);
insert into rr_dispatch_private.rate_auto_start(owner_id)
  select rr_dispatch_private.broker_watch_owner() where rr_dispatch_private.broker_watch_owner() is not null;

create table rr_dispatch_private.rate_auto (
  file_id uuid primary key references rr_dispatch_private.rate_mail_files(id) on delete cascade,
  owner_id uuid not null references rr_dispatch_private.rate_auto_start(owner_id) on delete cascade,
  sha text not null check (sha ~ '^[a-f0-9]{64}$'),
  state text not null check(state in ('reading','review','retry','assigned')),
  attempts smallint not null default 1 check(attempts between 1 and 3),
  lease_id uuid, ticket_hash bytea unique, expires_at timestamptz, consumed_at timestamptz,
  next_attempt timestamptz, reason text, extracted jsonb, updated_at timestamptz not null default clock_timestamp(),
  unique(owner_id,sha)
);
revoke all on rr_dispatch_private.rate_auto_start,rr_dispatch_private.rate_auto from public,anon,authenticated,service_role;
alter table rr_dispatch_private.rate_auto_start enable row level security;
alter table rr_dispatch_private.rate_auto enable row level security;

create or replace function public.rr_rate_auto_claim(p_lease uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;
revoke all on function public.rr_rate_auto_claim(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_rate_auto_claim(uuid) to service_role;

-- A ticket grants one read of one SHA-verified PDF. No documents or operator IDs are returned.
create or replace function public.rr_rate_mail_ai_consume(p_ticket text,p_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if coalesce(p_ticket,'')!~'^[a-f0-9]{64}$' or coalesce(p_hash,'')!~'^[a-f0-9]{64}$' then return false; end if;
  update rr_dispatch_private.rate_auto a set consumed_at=clock_timestamp()
    from rr_dispatch_private.rate_mail_files f
   where a.ticket_hash=extensions.digest(p_ticket,'sha256') and a.state='reading' and a.consumed_at is null
     and a.expires_at>clock_timestamp() and a.sha=p_hash and a.owner_id=rr_dispatch_private.rate_mail_lease(a.lease_id)
     and f.id=a.file_id and f.owner_id=a.owner_id and f.sha256=p_hash and f.filed_document_id is null
     and rr_ai_private.budget_allows(a.owner_id);
  return found;
end $$;
revoke all on function public.rr_rate_mail_ai_consume(text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_rate_mail_ai_consume(text,text) to anon;

-- Isolated write path for a noninteractive email origin. The ordinary dispatch RPC
-- retains its signed-in reviewer check and owner_upload audit contract unchanged.
create or replace function rr_dispatch_private.file_auto_rate(
  f rr_dispatch_private.rate_mail_files, m rr_dispatch_private.rate_mail_messages,
  p_operator_id uuid, p_result jsonb, p_base64 text
) returns uuid language plpgsql set search_path='' as $$
declare
  v_owner uuid:=f.owner_id;
  v_trip public.rr_lease_loads;
  v_broker text:=btrim(p_result->>'broker');
  v_number text:=btrim(p_result->>'loadNumber');
  p_fields jsonb:=p_result->'fields';
  v_rules jsonb:=coalesce(p_fields->'broker_rules','{}'::jsonb);
  p_file_name text:=f.name; p_sha256 text:=f.sha256;
  v_raw bytea; v_tail bytea; v_size integer; v_part integer;
  v_doc uuid; v_pickup timestamptz; v_delivery timestamptz;
begin
  -- Never accept a load ID, operator or an email action from the extraction.
  if not exists(select 1 from public.rr_lease_operators o join auth.users u on
      u.id=case when o.workspace_kind='carrier' then v_owner else o.driver_user_id end
    where o.id=p_operator_id and o.carrier_user_id=v_owner and o.company_archived_at is null
      and o.workspace_kind in ('carrier','leased') and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and coalesce(u.banned_until<=clock_timestamp(),true)
      for share of o) then raise exception 'Active driver required'; end if;
  if f.owner_id is distinct from m.owner_id or f.message_id is distinct from m.message_id
    or f.filed_document_id is not null or p_result->>'sha256' is distinct from f.sha256
    or coalesce(v_number,'')!~'^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$' or v_broker ilike '%amazon%'
    or octet_length(p_base64)>5592408 or octet_length(p_result::text)>65536
    or p_fields#>>'{steps,0,kind}' is distinct from 'pickup'
    or not exists(select 1 from jsonb_array_elements(p_fields->'steps') s where s->>'kind'='delivery')
    or exists(select 1 from jsonb_array_elements(p_fields->'steps') s
      where s - array['kind','title','place','address','reference','schedule','at','zone','detail','brokerEmail','brokerPhone']<>'{}'::jsonb
        or (s?'brokerEmail' and ((s->>'brokerEmail') is distinct from (p_result->>'brokerEmail') or s->>'title'<>'Broker contact')))
    then raise exception 'Invalid email assignment'; end if;
  if nullif(v_broker,'') is null or length(v_broker)>200 or v_broker ~ '[[:cntrl:]]'
     or nullif(v_number,'') is null or length(v_number)>120 or v_number ~ '[[:cntrl:]]' then
    raise exception 'Confirm the broker and load number.' using errcode='22023';
  end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or octet_length(p_fields::text)>524288
    or p_fields - array['gross_cents','pickup_address','delivery_address','steps','accessorials','broker_rules',
      'pickup_number','delivery_number','pickup_at','delivery_at','pickup_timezone','delivery_timezone','reefer_instructions'] <> '{}'
    or coalesce(p_fields->>'gross_cents','') !~ '^[1-9][0-9]{0,11}$'
    or (p_fields->>'gross_cents')::numeric>100000000000
    or jsonb_typeof(p_fields->'pickup_address') is distinct from 'string'
    or jsonb_typeof(p_fields->'delivery_address') is distinct from 'string'
    or (p_fields->>'pickup_address') !~ '[^[:space:]]' or (p_fields->>'delivery_address') !~ '[^[:space:]]'
    or length(p_fields->>'pickup_address')>1000 or length(p_fields->>'delivery_address')>1000
    or jsonb_typeof(p_fields->'steps') is distinct from 'array' then
    raise exception 'Confirm the gross, pickup, delivery and dispatch instructions.' using errcode='22023';
  end if;
  if exists(select from jsonb_each(p_fields) f where f.key in
       ('pickup_number','delivery_number','reefer_instructions','pickup_at','delivery_at','pickup_timezone','delivery_timezone')
       and (jsonb_typeof(f.value) not in ('null','string')
         or length(f.value#>>'{}')>case when f.key='reefer_instructions' then 2000 else 200 end))
    or jsonb_array_length(p_fields->'steps') not between 1 and 50
    or exists(select from jsonb_array_elements(p_fields->'steps') s where jsonb_typeof(s)<>'object'
       or jsonb_typeof(s->'title') is distinct from 'string' or jsonb_typeof(s->'detail') is distinct from 'string'
       or (s->>'title') !~ '[^[:space:]]' or (s->>'detail') !~ '[^[:space:]]'
       or length(s->>'title')>200 or length(s->>'detail')>2000) then
    raise exception 'Review the references and each dispatch step.' using errcode='22023';
  end if;
  if jsonb_typeof(v_rules)<>'object' or v_rules - array['tracking','detention','layover','lumper','podDeadline'] <> '{}'
    or exists(select from jsonb_each(v_rules) r where jsonb_typeof(r.value)<>'string' or length(r.value#>>'{}')>2000) then
    raise exception 'Review the broker requirements.' using errcode='22023';
  end if;
  if exists(select from (
      select p_fields->>'pickup_at' as stamp,p_fields->>'pickup_timezone' as zone_name
      union all select p_fields->>'delivery_at',p_fields->>'delivery_timezone'
      union all select s->>'at',s->>'zone' from jsonb_array_elements(p_fields->'steps') s
        where s->>'kind' in ('pickup','delivery')
    ) t
    where (t.zone_name is not null and not exists(select from pg_catalog.pg_timezone_names z where z.name=t.zone_name))
       or (t.stamp is not null and (t.zone_name is null
           or t.stamp !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))) then
    raise exception 'Appointments need an explicit offset and time zone.' using errcode='22023';
  end if;
  begin
    v_pickup:=(p_fields->>'pickup_at')::timestamptz;
    v_delivery:=(p_fields->>'delivery_at')::timestamptz;
    if exists(select from (
        select (s->>'at')::timestamptz as stamp,lag((s->>'at')::timestamptz) over(order by n) as prior_stamp
        from jsonb_array_elements(p_fields->'steps') with ordinality route(s,n)
        where s->>'kind' in ('pickup','delivery') and s->>'at' is not null
      ) times where stamp<prior_stamp) then
      raise exception 'Check the appointment times and stop order.' using errcode='22023';
    end if;
  exception when data_exception then
    raise exception 'Check the appointment dates and times.' using errcode='22023';
  end;
  if v_delivery<v_pickup then
    raise exception 'Check the order of the pickup and delivery times.' using errcode='22023';
  end if;

  if p_file_name is null or length(p_file_name) not between 5 and 255 or p_file_name !~* '[.]pdf$'
    or p_file_name ~ '[[:cntrl:]/]' or strpos(p_file_name,chr(92))>0
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_base64 is null or octet_length(p_base64) not between 1 and 16777216 then
    raise exception 'Choose an original PDF up to 12 MB.' using errcode='22023';
  end if;
  begin
    v_raw:=decode(p_base64,'base64');
  exception when data_exception then
    raise exception 'Invalid PDF encoding.' using errcode='22023';
  end;
  v_size:=octet_length(v_raw);
  v_tail:=btrim(substring(v_raw from greatest(1,v_size-1023)),decode('00090a0c0d20','hex'));
  if v_size not between 10 and 12582912 or substring(v_raw from 1 for 5)<>'%PDF-'::bytea
    or substring(v_tail from octet_length(v_tail)-4)<>'%%EOF'::bytea
    or encode(sha256(v_raw),'hex')<>p_sha256 or translate(encode(v_raw,'base64'),chr(10),'')<>p_base64 then
    raise exception 'Incomplete PDF or checksum mismatch.' using errcode='22023';
  end if;


  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||lower(v_broker)||':'||lower(v_number),0));
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||p_sha256,0));
  if exists(select 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
       left join public.rr_lease_documents d on d.load_id=l.id where o.carrier_user_id=v_owner
        and (lower(btrim(l.load_number))=lower(v_number) or d.sha256=p_sha256))
    or exists(select 1 from public.rr_lease_mail_events e where e.carrier_user_id=v_owner and e.sha256=p_sha256)
    or exists(select 1 from rr_lease_private.step2c_mail_sources src
        join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
        join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
        where src.carrier_user_id=v_owner and a.sha256=p_sha256 and r.resolved_at is null)
    then raise exception 'Review existing freight' using errcode='23505'; end if;
    insert into public.rr_lease_loads(operator_id,broker_name,load_number,status)
      values(p_operator_id,v_broker,v_number,'staging') returning * into v_trip;
    -- The existing broker trigger can route an Amazon load to direct pay.
    -- Keep the same freight-only boundary as the independent intake review.
    if v_trip.billing_channel<>'FIRSTLINE_FACTORED' or v_trip.load_type<>'FREIGHT' then
      raise exception 'Use the direct freight workflow for this broker.' using errcode='22023';
    end if;
    perform rr_lease_private.step2b_prepare_itemized(v_trip.id,p_fields->'accessorials');

    v_doc:=gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path)
      values(v_doc,v_trip.id,'ratecon',p_file_name,'application/pdf',v_size,p_sha256,'database',
        p_operator_id::text||'/'||v_trip.id::text||'/'||v_doc::text);
    for v_part in 0..((v_size-1)/49152) loop
      perform public.rr_lease_put_chunk(v_doc,v_part,
        translate(encode(substring(v_raw from 1+v_part*49152 for 49152),'base64'),chr(10),''));
    end loop;
    if public.rr_lease_finish_original(v_doc) is not true then
      raise exception 'Could not finalize the stored original.';
    end if;
    -- The stable read must run in a new statement after chunk verification.
    if public.rr_lease_original_ready(v_doc) is not true then
      raise exception 'Could not verify the stored original.';
    end if;
    update public.rr_lease_documents set is_current=true,operator_visible=true where id=v_doc;
    -- Reuse the application's assignment, pay split and notification triggers.
    update public.rr_lease_loads set gross_cents=(p_fields->>'gross_cents')::bigint,
      pickup_address=btrim(p_fields->>'pickup_address'),delivery_address=btrim(p_fields->>'delivery_address'),
      pickup_number=p_fields->>'pickup_number',delivery_number=p_fields->>'delivery_number',
      pickup_at=v_pickup,delivery_at=v_delivery,pickup_timezone=p_fields->>'pickup_timezone',
      delivery_timezone=p_fields->>'delivery_timezone',reefer_instructions=p_fields->>'reefer_instructions',
      steps=p_fields->'steps',broker_rules=v_rules,status='assigned',updated_at=clock_timestamp()
      where id=v_trip.id and operator_id=p_operator_id and status='staging' returning * into strict v_trip;

  insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,
     sender_email,sha256,verified_for_billing,evidence)
   values(v_owner,v_trip.id,v_doc,m.message_id,'email',m.sender,p_sha256,false,
    'Automatic rate confirmation import from connected mailbox. Verified PDF and unique full driver name. Source '||f.id::text);
  return v_doc;
end $$;
revoke all on function rr_dispatch_private.file_auto_rate(rr_dispatch_private.rate_mail_files,rr_dispatch_private.rate_mail_messages,uuid,jsonb,text)
  from public,anon,authenticated,service_role;

create or replace function public.rr_rate_auto_result(
 p_lease uuid,p_id uuid,p_ticket text,p_result jsonb,p_base64 text,p_error text
) returns boolean language plpgsql security definer set search_path='' as $$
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
    if exists(select 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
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
end $$;
revoke all on function public.rr_rate_auto_result(uuid,uuid,text,jsonb,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_rate_auto_result(uuid,uuid,text,jsonb,text,text) to service_role;

-- Preserve the owner-only manual PDF path, including pre-rollout files.
create or replace function rr_dispatch_private.rate_mail_inbox() returns jsonb
language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.layout_owner(false); rows_ jsonb; pending_ int; total_ int; review_ int;
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows_ from (
    select f.id,f.name,f.byte_size as size,m.subject,m.sender,m.received_at as "receivedAt",
        a.state as "autoState", a.reason, a.extracted
    from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
    left join rr_dispatch_private.rate_auto a on a.owner_id=f.owner_id and a.file_id=f.id
    where f.owner_id=office and f.filed_document_id is null
    order by (a.state='review') desc nulls last,m.received_at desc,f.id limit 50
  ) x;
  select count(*) into pending_ from rr_dispatch_private.rate_mail_messages where owner_id=office and scanned_at is null;
  select count(*),count(*) filter(where a.state='review') into total_,review_ from rr_dispatch_private.rate_mail_files f
    left join rr_dispatch_private.rate_auto a on a.owner_id=f.owner_id and a.file_id=f.id
    where f.owner_id=office and f.filed_document_id is null;
  return jsonb_build_object('files',rows_,'pendingMessages',pending_,'total',total_,'reviewCount',review_,
    'enabled',coalesce(rr_dispatch_private.broker_watch_owner()=office,false));
end $$;
notify pgrst,'reload schema';
