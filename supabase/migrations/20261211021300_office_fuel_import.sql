-- Receipt originals live in the operator workspace. The private scheduler
-- reads only while Narta's separate fuel-specific mailbox grant is active.
begin;
set local lock_timeout='4s';

create table rr_lease_private.office_fuel_sync (
  singleton boolean primary key default true check(singleton),
  checked_through timestamptz not null default (date_trunc('week',clock_timestamp() at time zone 'America/Chicago') at time zone 'America/Chicago'),
  next_run_at timestamptz not null default clock_timestamp(),
  ticket_hash bytea, ticket_expires_at timestamptz,
  lease_id uuid, lease_until timestamptz, failures integer not null default 0
);
insert into rr_lease_private.office_fuel_sync(singleton) values(true);
create table rr_lease_private.office_fuel_runs (
  id uuid primary key, started_at timestamptz not null default clock_timestamp(),
  from_at timestamptz not null, through_at timestamptz not null,
  finished_at timestamptz, success boolean, error_code text,
  filed integer not null default 0, duplicates integer not null default 0, held integer not null default 0
);
create table rr_lease_private.office_fuel_items (
  source_ref text primary key, message_id text, details jsonb not null default '{}',
  status text not null check(status in ('filed','duplicate','review')),
  document_id uuid references public.rr_lease_wallet_documents(id), reason text,
  last_checked_at timestamptz not null default clock_timestamp(), retry_after timestamptz,
  -- Preserve a confirmed document even when newer evidence conflicts.
  slot_key text, amount_cents bigint, finance_status text
);
create index office_fuel_retries on rr_lease_private.office_fuel_items(retry_after) where retry_after is not null;
create table rr_lease_private.office_fuel_observations (
  run_id uuid not null references rr_lease_private.office_fuel_runs(id),
  message_id text not null, status text not null check(status in ('filed','duplicate','review')),
  primary key(run_id,message_id)
);
alter table rr_lease_private.office_fuel_sync enable row level security;
alter table rr_lease_private.office_fuel_runs enable row level security;
alter table rr_lease_private.office_fuel_items enable row level security;
alter table rr_lease_private.office_fuel_observations enable row level security;
revoke all on rr_lease_private.office_fuel_sync,rr_lease_private.office_fuel_runs,
  rr_lease_private.office_fuel_items,rr_lease_private.office_fuel_observations from public,anon,authenticated,service_role;

create function rr_lease_private.wake_office_fuel() returns void
language plpgsql security definer set search_path='' as $$
declare ticket text; now_ timestamptz:=clock_timestamp();
begin
  if rr_lease_private.office_fuel_carrier() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return; end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  update rr_lease_private.office_fuel_sync set ticket_hash=extensions.digest(ticket,'sha256'),
    ticket_expires_at=now_+interval '90 seconds' where singleton and next_run_at<=now_
    and (lease_until is null or lease_until<=now_) and (ticket_expires_at is null or ticket_expires_at<=now_);
  if found then
    perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-fuel-email-import',
      body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=120000);
  end if;
end $$;

create function public.rr_office_fuel_claim(p_ticket text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.office_fuel_sync; lease_ uuid:=gen_random_uuid(); now_ timestamptz:=clock_timestamp();
  from_ timestamptz; through_ timestamptz; retries jsonb;
begin
  if rr_lease_private.office_fuel_carrier() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or coalesce(p_ticket,'') !~ '^[a-f0-9]{64}$' then return null; end if;
  select * into job from rr_lease_private.office_fuel_sync where singleton and ticket_expires_at>now_
    and ticket_hash=extensions.digest(p_ticket,'sha256') and next_run_at<=now_
    and (lease_until is null or lease_until<=now_) for update;
  if not found then return null; end if;
  if job.lease_id is not null then
    update rr_lease_private.office_fuel_runs set success=false,error_code='lease_expired',finished_at=now_
      where id=job.lease_id and finished_at is null;
  end if;
  from_:=job.checked_through-interval '1 day';
  through_:=least(now_,job.checked_through+interval '7 days');
  insert into rr_lease_private.office_fuel_runs(id,from_at,through_at) values(lease_,from_,through_);
  update rr_lease_private.office_fuel_sync set ticket_hash=null,ticket_expires_at=null,
    lease_id=lease_,lease_until=now_+interval '4 minutes' where singleton;
  with selected as (
    select message_id from rr_lease_private.office_fuel_items where retry_after<=now_ and message_id is not null
      group by message_id order by min(retry_after),message_id limit 10
  ), rotate as (
    update rr_lease_private.office_fuel_items i set retry_after=now_+interval '1 day'
    from selected s where i.message_id=s.message_id and i.retry_after is not null
  ) select coalesce(jsonb_agg(message_id),'[]'::jsonb) into retries from selected;
  return jsonb_build_object('lease_id',lease_,'from_at',from_,'through_at',through_,'retry_messages',retries);
end $$;

create function rr_lease_private.require_fuel_lease(p_lease_id uuid) returns uuid
language plpgsql security invoker set search_path='' as $$
declare c uuid:=rr_lease_private.office_fuel_carrier();
begin
  if c is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then raise exception 'Fuel import is disconnected'; end if;
  perform 1 from rr_lease_private.office_fuel_sync where singleton and lease_id=p_lease_id and lease_until>clock_timestamp() for update;
  if not found then raise exception 'Fuel import lease expired'; end if;
  return c;
end $$;

-- The existing intake queue limits each key component to 1024 characters.
-- Keep the full provider locator in office_fuel_items for replay.
create function rr_lease_private.fuel_review_key(source_ text) returns text
language sql immutable strict set search_path='' as $$
  select case when length(source_)<=1024 then source_ else
    'outlook:nartaexpress@hotmail.com:sha256:'||encode(sha256(convert_to(source_,'UTF8')),'hex') end
$$;

-- A resolved intake entry is immutable. Keep that decision, opening a new
-- occurrence if the same source subsequently needs review again.
create function rr_lease_private.open_fuel_review(c uuid,src text,kind_ text,why text) returns void
language plpgsql security invoker set search_path='' as $$
declare key_ text:=rr_lease_private.fuel_review_key(src); generation_ integer;
begin
  update rr_lease_private.intake_review set reason=why where carrier_user_id=c and source_ref=key_
    and (attachment_ref=kind_ or attachment_ref like kind_||':%') and resolved_at is null;
  if found then return; end if;
  select count(*) into generation_ from rr_lease_private.intake_review where carrier_user_id=c and source_ref=key_
    and (attachment_ref=kind_ or attachment_ref like kind_||':%');
  insert into rr_lease_private.intake_review(carrier_user_id,source_ref,attachment_ref,reason)
    values(c,key_,case when generation_=0 then kind_ else kind_||':'||generation_ end,why);
end $$;

create function public.rr_office_fuel_review(p_lease_id uuid,p_source_ref text,p_reason text,p_message_id text default null) returns boolean
language plpgsql security definer set search_path='' as $$
declare c uuid:=rr_lease_private.require_fuel_lease(p_lease_id); resolved_doc uuid;
begin
  if coalesce(p_source_ref,'') !~ '^outlook:nartaexpress@hotmail[.]com:[^[:cntrl:]]+$' or length(p_source_ref)>2048
    or coalesce(length(btrim(p_reason)),0) not between 1 and 450
    or (p_message_id is not null and (length(p_message_id) not between 1 and 2048 or p_message_id ~ '[[:cntrl:][:space:]]'))
    then raise exception 'Invalid fuel review source'; end if;
  -- A verified manual resolution of this exact immutable message still
  -- applies when Graph later repeats the identical message-level hold.
  if p_message_id is not null and p_source_ref='outlook:nartaexpress@hotmail.com:'||p_message_id||':message' then
    select r.wallet_document_id into resolved_doc from rr_lease_private.intake_review r
      join public.rr_lease_wallet_documents d on d.id=r.wallet_document_id and d.is_current and d.is_ready and d.category='fuel_receipt'
      join public.rr_lease_operators o on o.id=d.operator_id and o.carrier_user_id=c
      where r.carrier_user_id=c and r.source_ref=rr_lease_private.fuel_review_key(p_source_ref)
        and (r.attachment_ref='native-fuel-receipt' or r.attachment_ref like 'native-fuel-receipt:%')
        and r.resolved_at is not null and r.reason=p_reason
        and exists(select from rr_lease_private.wallet_sources w where w.document_id=d.id
          and starts_with(w.source_ref,'outlook:nartaexpress@hotmail.com:'||p_message_id||':'))
        and not exists(select from rr_lease_private.intake_review u where u.carrier_user_id=c and u.source_ref=r.source_ref
          and (u.attachment_ref='native-fuel-receipt' or u.attachment_ref like 'native-fuel-receipt:%') and u.resolved_at is null)
      order by r.resolved_at desc limit 1;
    if found then
      update rr_lease_private.office_fuel_items set status='duplicate',document_id=resolved_doc,retry_after=null,
        reason=null,last_checked_at=clock_timestamp() where source_ref=p_source_ref;
      insert into rr_lease_private.office_fuel_observations values(p_lease_id,p_message_id,'duplicate')
        on conflict(run_id,message_id) do nothing;
      return true;
    end if;
  end if;
  insert into rr_lease_private.office_fuel_items(source_ref,message_id,status,reason,retry_after)
    values(p_source_ref,p_message_id,'review',p_reason,clock_timestamp()+interval '1 day')
    on conflict(source_ref) do update set status='review',reason=excluded.reason,retry_after=excluded.retry_after,
      message_id=coalesce(excluded.message_id,rr_lease_private.office_fuel_items.message_id),last_checked_at=clock_timestamp();
  perform rr_lease_private.open_fuel_review(c,p_source_ref,'native-fuel-receipt',p_reason);
  insert into rr_lease_private.office_fuel_observations values(p_lease_id,coalesce(p_message_id,p_source_ref),'review')
    on conflict(run_id,message_id) do update set status='review';
  return true;
end $$;

create function public.rr_office_fuel_record(p_lease_id uuid,p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c uuid:=rr_lease_private.require_fuel_lease(p_lease_id); op public.rr_lease_operators;
  src text:=p_receipt->>'sourceRef'; msg text:=p_receipt->>'messageId'; ref text:=lower(p_receipt->>'reference');
  driver_ text:=lower(regexp_replace(btrim(p_receipt->>'driver'),'[[:space:]]+',' ','g')); truck_ text:=p_receipt->>'truck';
  issue_ date; cents_ bigint; file_ text:=p_receipt->>'fileName'; mime_ text:=p_receipt->>'mime'; bytes_ bytea;
  sha_ text:=p_receipt->>'sha256'; evidence_ text; details_ jsonb; title_ text; problem text; result_ text; doc_id uuid;
  current_ public.rr_lease_wallet_documents; i integer; finance_ text; old_ref text;
begin
  if coalesce(src,'') !~ '^outlook:nartaexpress@hotmail[.]com:[^[:cntrl:]]+$' or length(src)>2048
    or coalesce(length(msg),0) not between 1 and 2048 or msg~'[[:cntrl:][:space:]]' then raise exception 'Invalid fuel source'; end if;
  if ref~'^t[0-9]{1,32}$' then ref:='mudflap:'||ref; end if;
  if coalesce(ref,'')!~'^mudflap:t[0-9]{1,32}$' or coalesce(p_receipt->>'amountCents','')!~'^[1-9][0-9]{0,11}$'
     or coalesce(p_receipt->>'issuedOn','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(length(btrim(p_receipt->>'title')),0) not between 1 and 160
     then problem:='Purchase date, total or transaction identifier requires review.';
  else
    begin issue_:=(p_receipt->>'issuedOn')::date;
    exception when datetime_field_overflow or invalid_datetime_format then problem:='Invalid purchase date.'; end;
    cents_:=(p_receipt->>'amountCents')::bigint;
    if cents_>100000000000 or issue_>(clock_timestamp() at time zone 'Pacific/Kiritimati')::date then problem:='Invalid purchase date or amount.'; end if;
  end if;
  -- These two full-name and truck pairs are the dispatch-verified assignments.
  -- The registered record must still belong to this carrier and be active.
  select * into op from public.rr_lease_operators where carrier_user_id=c and company_archived_at is null
    and lower(regexp_replace(trim(driver_name),'[[:space:]]+',' ','g'))=driver_
    and (id='accd2c46-63e7-470d-a67b-a5c6f5108f2a' and workspace_kind='carrier' and driver_='arben oruci' and truck_='228'
      or id='0d4fe1a5-d3c7-4182-a54a-b9e9e75e156f' and workspace_kind='leased' and driver_='shkumbin hasangjekaj' and truck_='0806') for update;
  if op.id is null then problem:='Purchaser and truck do not match a verified active Narta operator.'; end if;
  if problem is null then
    if coalesce(sha_,'')!~'^[0-9a-f]{64}$' or coalesce(length(p_receipt->>'data'),0) not between 4 and 2796204
      or coalesce(file_,'')!~*'^[^/\\[:cntrl:]]{1,251}[.](pdf|json)$'
      or not (coalesce(mime_,'')='application/pdf' and lower(file_) like '%.pdf'
         or coalesce(mime_,'')='application/json' and lower(file_) like '%.json')
      then problem:='Original receipt file is missing or unsupported.';
    else
      begin bytes_:=decode(p_receipt->>'data','base64');
      exception when invalid_parameter_value or invalid_text_representation then problem:='Original receipt encoding is invalid.'; end;
      if bytes_ is null or octet_length(bytes_) not between 1 and 2097152 or encode(sha256(bytes_),'hex')<>sha_
        or (mime_='application/pdf' and substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8'))
        then problem:='Original file size, format or checksum could not be verified.'; end if;
    end if;
  end if;
  if problem is null then
    -- Hold other driver assignments, revised bytes and inconsistent originals.
    -- Never replace a current wallet original automatically.
    perform pg_advisory_xact_lock(hashtextextended(c::text||':'||ref,0));
    select w.* into current_ from public.rr_lease_wallet_documents w join public.rr_lease_operators o on o.id=w.operator_id
      where o.carrier_user_id=c and w.slot_key=ref and w.is_current order by w.id limit 1;
    if exists(select from public.rr_lease_wallet_documents w join public.rr_lease_operators o on o.id=w.operator_id
      where o.carrier_user_id=c and w.slot_key=ref and (w.operator_id<>op.id or (w.is_current and
        (w.category<>'fuel_receipt' or not w.is_ready or w.issued_on is distinct from issue_ or w.sha256<>sha_))))
      or exists(select from rr_lease_private.wallet_sources s join public.rr_lease_wallet_documents w on w.id=s.document_id
        where s.source_ref=src and (w.operator_id<>op.id or w.slot_key<>ref or w.sha256<>sha_))
      or exists(select from rr_lease_private.office_fuel_items where slot_key=ref and amount_cents is distinct from cents_)
      then problem:='Transaction, original or driver conflicts with existing evidence; review the correction.';
    end if;
  end if;
  if problem is not null then
    perform public.rr_office_fuel_review(p_lease_id,src,problem,msg);
    return jsonb_build_object('status','review','reason',problem);
  end if;
  evidence_:='Mudflap purchaser '||(p_receipt->>'driver')||', truck '||truck_||', '||ref||', total cents '||cents_||'.';
  details_:=jsonb_strip_nulls(jsonb_build_object('transaction',ref,'date',issue_,'cents',cents_,
    'driver',op.driver_name,'truck',truck_,'location',nullif(left(p_receipt->>'location',180),''),
    'gallons',case when p_receipt->>'gallons'~'^[0-9]{1,5}([.][0-9]{1,4})?$' then (p_receipt->>'gallons')::numeric end,
    'defGallons',case when p_receipt->>'defGallons'~'^[0-9]{1,5}([.][0-9]{1,4})?$' then (p_receipt->>'defGallons')::numeric end,
    'paymentBrand',case when upper(p_receipt#>>'{paymentMethod,brand}') in ('MASTERCARD','VISA','DISCOVER','AMEX')
      then upper(p_receipt#>>'{paymentMethod,brand}') end,
    'paymentLast4',case when p_receipt#>>'{paymentMethod,last4}'~'^[0-9]{4}$' then p_receipt#>>'{paymentMethod,last4}' end));
  title_:='Mudflap · Truck '||truck_||' · $'||to_char(cents_/100.0,'FM9999999990.00')
    ||' · '||coalesce(nullif(left(p_receipt->>'location',90),''),upper(split_part(ref,':',2)));
  -- A source or slot race with manual intake must roll back all chunks together.
  begin
    doc_id:=public.rr_lease_wallet_begin(op.id,ref,'fuel_receipt',title_,file_,mime_,
      octet_length(bytes_),sha_,src,evidence_,issue_);
    if current_.id is null then
      for i in 0..(octet_length(bytes_)-1)/49152 loop
        perform public.rr_lease_wallet_put_chunk(doc_id,i,translate(encode(substring(bytes_ from i*49152+1 for 49152),'base64'),E'\n',''));
      end loop;
      perform public.rr_lease_wallet_finish(doc_id);
    end if;
  exception when raise_exception or unique_violation or invalid_text_representation or check_violation then
    problem:='Original and current wallet evidence need reconciliation.';
    perform public.rr_office_fuel_review(p_lease_id,src,problem,msg);
    return jsonb_build_object('status','review','reason',problem);
  end;
  if not exists(select from public.rr_lease_wallet_documents where id=doc_id and is_ready and is_current and sha256=sha_)
    then raise exception 'Fuel original readback failed'; end if;
  result_:=case when current_.id is null then 'filed' else 'duplicate' end;
  insert into rr_lease_private.office_fuel_items(source_ref,message_id,status,document_id,slot_key,amount_cents,details)
    values(src,msg,result_,doc_id,ref,cents_,details_)
    on conflict(source_ref) do update set status=excluded.status,document_id=excluded.document_id,
      slot_key=excluded.slot_key,amount_cents=excluded.amount_cents,message_id=excluded.message_id,details=excluded.details,
      last_checked_at=clock_timestamp(),retry_after=null,reason=null;
  for old_ref in select source_ref from rr_lease_private.office_fuel_items
    where message_id=msg and (source_ref=src or source_ref='outlook:nartaexpress@hotmail.com:'||msg||':message') loop
    update rr_lease_private.intake_review set resolved_at=clock_timestamp(),wallet_document_id=doc_id
      where carrier_user_id=c and source_ref=rr_lease_private.fuel_review_key(old_ref)
        and (attachment_ref='native-fuel-receipt' or attachment_ref like 'native-fuel-receipt:%') and resolved_at is null;
    if old_ref<>src then update rr_lease_private.office_fuel_items set status='duplicate',document_id=doc_id,
      retry_after=null,reason=null where source_ref=old_ref; end if;
  end loop;
  insert into rr_lease_private.office_fuel_observations values(p_lease_id,msg,result_)
    on conflict(run_id,message_id) do update set status=case when rr_lease_private.office_fuel_observations.status='filed'
      then 'filed' else excluded.status end;
  -- A verified original remains in the driver's wallet when its payment
  -- cannot be reconciled. Delegate financial writes to the scoped helper.
  finance_:=rr_lease_private.office_fuel_finance(c,op.id,doc_id,p_receipt||jsonb_build_object('reference',ref));
  update rr_lease_private.office_fuel_items set finance_status=finance_,
    retry_after=case when finance_ in ('existing','booked') then null else clock_timestamp()+interval '1 day' end
    where source_ref=src;
  if finance_ in ('existing','booked') then
    update rr_lease_private.intake_review set resolved_at=clock_timestamp(),wallet_document_id=doc_id
      where carrier_user_id=c and source_ref=rr_lease_private.fuel_review_key(src)
        and (attachment_ref='native-fuel-finance' or attachment_ref like 'native-fuel-finance:%') and resolved_at is null;
  else
    perform rr_lease_private.open_fuel_review(c,src,'native-fuel-finance',case when finance_='conflict' then
      'Existing financial entry conflicts with the verified receipt. Reconcile the operator, original, date and charge.'
      else 'Fuel original filed. Reconcile verified payer, actual amount and authorized treatment before posting.' end);
  end if;
  return jsonb_build_object('status',result_,'document_id',doc_id,'finance',finance_);
end $$;

create function public.rr_office_fuel_finish(p_lease_id uuid,p_success boolean,p_error text default null) returns boolean
language plpgsql security definer set search_path='' as $$
declare c uuid:=rr_lease_private.require_fuel_lease(p_lease_id); done_ timestamptz:=clock_timestamp(); cutoff_ timestamptz;
begin
  if p_success is null or (p_error is not null and p_error!~'^[a-zA-Z0-9_.-]{1,80}$')
    then raise exception 'Invalid import result'; end if;
  update rr_lease_private.office_fuel_runs r set finished_at=done_,success=p_success,error_code=p_error,
    filed=(select count(*) from rr_lease_private.office_fuel_observations where run_id=r.id and status='filed'),
    duplicates=(select count(*) from rr_lease_private.office_fuel_observations where run_id=r.id and status='duplicate'),
    held=(select count(*) from rr_lease_private.office_fuel_observations where run_id=r.id and status='review')
    where id=p_lease_id returning through_at into strict cutoff_;
  update rr_lease_private.office_fuel_sync set lease_id=null,lease_until=null,
    checked_through=case when p_success then greatest(checked_through,cutoff_) else checked_through end,
    next_run_at=case when not p_success then done_+make_interval(mins=>least(60,5*(1<<least(failures,4))))
      when cutoff_<done_-interval '1 hour' then done_ else
        (((done_ at time zone 'America/Chicago')::date+1+time '00:57') at time zone 'America/Chicago') end,
    failures=case when p_success then 0 else least(failures+1,8) end where singleton and lease_id=p_lease_id;
  return true;
end $$;

revoke all on function rr_lease_private.wake_office_fuel(),rr_lease_private.require_fuel_lease(uuid),
  rr_lease_private.fuel_review_key(text),rr_lease_private.open_fuel_review(uuid,text,text,text),public.rr_office_fuel_claim(text),public.rr_office_fuel_record(uuid,jsonb),
  public.rr_office_fuel_review(uuid,text,text,text),public.rr_office_fuel_finish(uuid,boolean,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_office_fuel_claim(text),public.rr_office_fuel_record(uuid,jsonb),
  public.rr_office_fuel_review(uuid,text,text,text),public.rr_office_fuel_finish(uuid,boolean,text) to service_role;
do $$begin
  perform cron.schedule('rr-office-fuel-import','* * * * *','select rr_lease_private.wake_office_fuel()');
end$$;
notify pgrst,'reload schema';
commit;
