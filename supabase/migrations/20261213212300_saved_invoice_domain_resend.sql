-- Owner-approved recovery of a verified bounced invoice. The original
-- financial document and billing amount are immutable; one domain attempt
-- per original packet. No public mail sender or new invoice claim.
begin;
set local lock_timeout='4s';
create table rr_lease_private.company_saved_domain_resends(
  claim_id uuid primary key references rr_lease_private.company_packet_attempts(claim_id),
  load_id uuid not null references public.rr_lease_loads(id),
  owner_id uuid not null,
  document_id uuid not null references public.rr_lease_documents(id),
  billing_revision integer not null check(billing_revision>0),
  packet_sha256 text not null check(packet_sha256 ~ '^[a-f0-9]{64}$'),
  rate_sha256 text check(rate_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'sending' check(status in ('sending','review','submitted')),
  claimed_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
alter table rr_lease_private.company_saved_domain_resends enable row level security;
revoke all on rr_lease_private.company_saved_domain_resends from public,anon,authenticated,service_role;

create function public.rr_company_saved_domain_resend_claim(
  p_actor uuid,p_load_id uuid,p_document_id uuid,p_revision integer,p_sha256 text,p_rate jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  b rr_lease_private.company_billing_events;
  a rr_lease_private.company_packet_attempts;
  prior rr_lease_private.company_saved_domain_resends;
  rdoc public.rr_lease_documents;
  scan_ rr_lease_private.company_scan_versions;
  original_ jsonb; source_ jsonb; rate_ jsonb:='null'::jsonb;
  rate_hash_ text; bounce_ timestamptz; op_ uuid;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}';end if;
  perform rr_lease_private.lock_company_team(p_actor);
  select l.operator_id into op_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=p_actor and o.company_archived_at is null
    for update of l;
  if not found then return '{"status":"denied"}';end if;
  select * into b from rr_lease_private.current_company_billing where load_id=p_load_id and carrier_user_id=p_actor;
  if not found or b.revision is distinct from p_revision or b.status<>'invoiced' or b.source<>'outlook'
    or b.received_at is not null or b.invoice_number !~ '^NEX-[A-Za-z0-9._-]{1,60}$' then return '{"status":"stale"}';end if;
  select * into a from rr_lease_private.company_packet_attempts where load_id=p_load_id and owner_id=p_actor
    and status='accepted' and packet_document_id=p_document_id and packet_sha256=p_sha256
    and invoice_number=b.invoice_number and total_cents=b.amount_cents;
  if not found then return '{"status":"stale"}';end if;
  select * into prior from rr_lease_private.company_saved_domain_resends where claim_id=a.claim_id;
  if found then return jsonb_build_object('status',case when prior.status='submitted' then 'submitted' else 'review' end);end if;
  -- The original invoice must never be submitted through a second provider
  -- if that packet already has a Resend receipt.
  if exists(select from rr_lease_private.company_resend_invoice_receipts where load_id=p_load_id) then
    return '{"status":"review"}';end if;
  select max(e.recorded_at) into bounce_ from rr_lease_private.company_invoice_bounce_evidence e
    where e.claim_id=a.claim_id and e.load_id=p_load_id and e.billing_revision=p_revision;
  if bounce_ is null or exists(select from public.rr_lease_audit_events x where x.entity_id=p_load_id and x.operator_id=op_
    and x.entity_type='load' and x.event_type in ('COMPANY_PACKET_RECEIVED','COMPANY_PACKET_DELIVERY_DISPUTED')
    and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=p_revision::text
    and (x.event_type='COMPANY_PACKET_RECEIVED' or x.created_at>bounce_)) then return '{"status":"review"}';end if;
  -- An uncertain or sent Outlook recovery must be reconciled before switching
  -- transports. A known ready, unsent draft may remain as historical evidence.
  if exists(select from rr_lease_private.company_invoice_resend_drafts d where d.load_id=p_load_id
    and (d.status in ('sent','preparing','review') or (d.status='ready' and
       (d.checked_at is null or d.checked_at<clock_timestamp()-interval '30 minutes')))) then return '{"status":"review"}';end if;
  original_:=rr_lease_private.invoice_resend_context(p_actor,p_load_id,p_document_id,p_revision,p_sha256,true);
  if original_->>'status' is distinct from 'valid' or original_->>'number' is distinct from b.invoice_number
    or original_->>'amountCents' is distinct from b.amount_cents::text or nullif(original_->>'pdf','') is null then
    return '{"status":"stale"}';end if;
  -- Only the current RateCon belonging to the archived packet can be included.
  -- A corrected copy is a second attachment, never a replacement invoice.
  select * into rdoc from public.rr_lease_documents where load_id=p_load_id and kind='ratecon'
    and is_current and is_ready and mime_type='application/pdf';
  if not found or (select count(*) from public.rr_lease_documents where load_id=p_load_id and kind='ratecon' and is_current and is_ready)<>1
    then return '{"status":"stale"}';end if;
  select value into source_ from jsonb_array_elements(a.sources) where value->>'id'=rdoc.id::text;
  if source_ is null or coalesce(source_->>'revision','')!~'^[0-9]{1,8}$' then return '{"status":"stale"}';end if;
  select * into scan_ from rr_lease_private.company_scan_versions where document_id=rdoc.id and load_id=p_load_id
    and carrier_user_id=p_actor order by revision desc limit 1;
  if found then
    if scan_.original_sha256 is distinct from rdoc.sha256 or scan_.revision<(source_->>'revision')::int
      or p_rate is null or p_rate->>'id' is distinct from rdoc.id::text or p_rate->>'revision' is distinct from scan_.revision::text
      or p_rate->>'sha256' is distinct from scan_.sha256 then return '{"status":"stale"}';end if;
    if scan_.revision>(source_->>'revision')::int then
      if scan_.byte_size is distinct from octet_length(scan_.pdf) or scan_.sha256 is distinct from encode(sha256(scan_.pdf),'hex')
        or scan_.byte_size<12 then return '{"status":"stale"}';end if;
      rate_hash_:=scan_.sha256;
      rate_:=jsonb_build_object('sha256',scan_.sha256,'pdf',replace(encode(scan_.pdf,'base64'),chr(10),''));
    end if;
  elsif (source_->>'revision')::int<>0 or source_->>'sha256' is distinct from rdoc.sha256
    or (p_rate is not null and p_rate<>'null'::jsonb) then return '{"status":"stale"}';end if;
  if length(original_->>'pdf')+coalesce(length(rate_->>'pdf'),0)>4194304 then return '{"status":"too_large"}';end if;
  insert into rr_lease_private.company_saved_domain_resends(claim_id,load_id,owner_id,document_id,billing_revision,packet_sha256,rate_sha256)
    values(a.claim_id,p_load_id,p_actor,p_document_id,p_revision,p_sha256,rate_hash_)
    on conflict(claim_id) do nothing;
  if not found then return '{"status":"review"}';end if;
  return jsonb_build_object('status','claimed','claimId',a.claim_id,'number',b.invoice_number,
    'amountCents',b.amount_cents,'pdf',original_->>'pdf','sha256',p_sha256,'rate',rate_);
end $fn$;

create function public.rr_company_saved_domain_resend_finish(
  p_load_id uuid,p_claim_id uuid,p_status text,p_provider_message_id text
) returns boolean language plpgsql security definer set search_path='' as $fn$
declare j rr_lease_private.company_saved_domain_resends; b rr_lease_private.company_billing_events;
  op_ uuid; number_ text;
begin
  if p_status is null or p_status not in ('review','submitted') or
    (p_status='submitted' and coalesce(p_provider_message_id,'')!~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    or (p_status='review' and p_provider_message_id is not null) then return false;end if;
  perform rr_lease_private.lock_company_team('adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid);
  select * into j from rr_lease_private.company_saved_domain_resends where claim_id=p_claim_id and load_id=p_load_id
    and owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid for update;
  if not found then return false;end if;
  if j.status='submitted' then return p_status='submitted' and exists(select from rr_lease_private.company_resend_invoice_receipts
    where claim_id=p_claim_id and load_id=p_load_id and provider_message_id=p_provider_message_id);end if;
  if j.status<>'sending' then return false;end if;
  if p_status='submitted' then
    insert into rr_lease_private.company_resend_invoice_receipts(claim_id,load_id,provider_message_id)
      values(p_claim_id,p_load_id,p_provider_message_id) on conflict(claim_id) do nothing;
    if not exists(select from rr_lease_private.company_resend_invoice_receipts where claim_id=p_claim_id and load_id=p_load_id
      and provider_message_id=p_provider_message_id) then return false;end if;
    -- Reopen delivery only after a durable provider receipt. The older
    -- bounce stays in history; provider submission does not prove receipt.
    select operator_id into op_ from public.rr_lease_loads where id=p_load_id for update;
    select invoice_number into number_ from rr_lease_private.company_packet_attempts where claim_id=p_claim_id;
    select * into b from rr_lease_private.current_company_billing where load_id=p_load_id and carrier_user_id=j.owner_id;
    if b.status='invoiced' and b.source='outlook' and b.revision=j.billing_revision and b.received_at is null
      and b.invoice_number=number_ and not exists(select from public.rr_lease_audit_events x
        where x.entity_id=p_load_id and x.operator_id=op_ and x.entity_type='load' and x.event_type='COMPANY_PACKET_RECEIVED'
        and x.after_data->>'invoice'=number_ and x.after_data->>'billingRevision'=j.billing_revision::text) then
      insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,db_role,after_data)
        values(op_,'load',p_load_id,'COMPANY_PACKET_DELIVERY_DISPUTED',j.owner_id,current_user,
          jsonb_build_object('billingRevision',j.billing_revision,'invoice',number_,
          'ownerReference','Verified domain resend submitted: '||p_provider_message_id,'assertion','provider_resubmitted'));
    end if;
  end if;
  update rr_lease_private.company_saved_domain_resends set status=p_status,finished_at=clock_timestamp() where claim_id=j.claim_id;
  return true;
end $fn$;

create function public.rr_company_saved_domain_resend_state(p_load_id uuid)
returns text language sql stable security definer set search_path='' as $fn$
  select case when auth.uid()='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    and exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
      where l.id=p_load_id and o.carrier_user_id=auth.uid() and o.company_archived_at is null)
    then coalesce((select j.status from rr_lease_private.company_saved_domain_resends j
      where j.load_id=p_load_id and j.owner_id=auth.uid() order by j.claimed_at desc limit 1),'none')
    else 'denied' end;
$fn$;
revoke all on function public.rr_company_saved_domain_resend_claim(uuid,uuid,uuid,integer,text,jsonb),
  public.rr_company_saved_domain_resend_finish(uuid,uuid,text,text),public.rr_company_saved_domain_resend_state(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_saved_domain_resend_claim(uuid,uuid,uuid,integer,text,jsonb),
  public.rr_company_saved_domain_resend_finish(uuid,uuid,text,text) to service_role;
grant execute on function public.rr_company_saved_domain_resend_state(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
