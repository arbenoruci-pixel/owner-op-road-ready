-- Reopen the exact issued invoice as an unsent Outlook copy. This path never
-- creates another invoice, alters an amount, sends mail, or records payment.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_invoice_resend_drafts (
  claim_id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  load_id uuid not null references public.rr_lease_loads(id),
  document_id uuid not null references public.rr_lease_documents(id),
  billing_revision integer not null check(billing_revision>0),
  sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
  previous_claim_id uuid unique references rr_lease_private.company_invoice_resend_drafts(claim_id),
  status text not null default 'preparing' check(status in ('preparing','ready','review','sent')),
  graph_id text,
  web_link text,
  created_at timestamptz not null default clock_timestamp(),
  checked_at timestamptz
);
alter table rr_lease_private.company_invoice_resend_drafts enable row level security;
revoke all on rr_lease_private.company_invoice_resend_drafts from public,anon,authenticated,service_role;
create index company_invoice_resend_load on rr_lease_private.company_invoice_resend_drafts(owner_id,load_id,created_at desc);
create unique index company_invoice_resend_message on rr_lease_private.company_invoice_resend_drafts(owner_id,graph_id) where graph_id is not null;

create function rr_lease_private.invoice_resend_context(p_actor uuid,p_load_id uuid,p_document_id uuid,
  p_revision integer,p_sha256 text,p_with_bytes boolean default false)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare b rr_lease_private.company_billing_events; d public.rr_lease_documents; original bytea; parts int; operator_ uuid;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}'; end if;
  select o.id into operator_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=p_actor and o.company_archived_at is null
      and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT' and l.cancelled_at is null
      and l.status in ('delivered','closed');
  if not found then return '{"status":"denied"}'; end if;
  select * into b from rr_lease_private.current_company_billing where load_id=p_load_id and carrier_user_id=p_actor;
  if not found or b.status<>'invoiced' or b.source<>'outlook' or b.revision is distinct from p_revision
    or b.invoice_number is null or b.amount_cents<=0
    or exists(select from public.rr_lease_factoring where load_id=p_load_id)
    or exists(select from public.rr_lease_factoring_events f where f.load_id=p_load_id and f.operator_id=operator_
      and f.carrier_user_id=p_actor and upper(btrim(f.invoice_reference))=upper(btrim(b.invoice_number))
      and f.event_type='FUNDING' and f.review_status='VERIFIED' and f.amount_cents=b.amount_cents and f.event_at<=now()
      and not exists(select from public.rr_lease_factoring_events r where r.reverses_id=f.id
        and r.event_type='REVERSAL' and r.review_status='VERIFIED')) then return '{"status":"stale"}'; end if;
  select * into d from public.rr_lease_documents where id=p_document_id and load_id=p_load_id
    and kind='invoice' and is_current and is_ready and mime_type='application/pdf' and storage_backend='database'
    and sha256=p_sha256 and byte_size between 12 and 18874368;
  if not found or not exists(select from rr_lease_private.company_packet_attempts a
    where a.owner_id=p_actor and a.load_id=p_load_id and a.status='accepted' and a.packet_document_id=d.id
      and a.packet_sha256=d.sha256 and a.invoice_number=b.invoice_number and a.total_cents=b.amount_cents)
    then return '{"status":"stale"}'; end if;
  if p_with_bytes then
    select count(*),string_agg(bytes,''::bytea order by chunk_index) into parts,original
      from rr_lease_private.document_chunks where document_id=d.id;
    if parts<>d.chunk_count or octet_length(original) is distinct from d.byte_size
      or encode(sha256(original),'hex') is distinct from d.sha256 then return '{"status":"stale"}'; end if;
  end if;
  return jsonb_build_object('status','valid','number',b.invoice_number,'amountCents',b.amount_cents,
    'pdf',case when p_with_bytes then translate(encode(original,'base64'),E'\n','') end);
end $$;
revoke all on function rr_lease_private.invoice_resend_context(uuid,uuid,uuid,integer,text,boolean) from public,anon,authenticated,service_role;

create function public.rr_company_invoice_resend_context(p_actor uuid,p_load_id uuid,p_document_id uuid,p_revision integer,p_sha256 text)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.invoice_resend_context(p_actor,p_load_id,p_document_id,p_revision,p_sha256,true);
$$;

create function public.rr_company_invoice_resend_claim(p_actor uuid,p_load_id uuid,p_document_id uuid,
  p_revision integer,p_sha256 text,p_previous_claim_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare state_ jsonb; job rr_lease_private.company_invoice_resend_drafts; previous_ rr_lease_private.company_invoice_resend_drafts; claim uuid;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}'; end if;
  perform rr_lease_private.step2c_lock_carrier(p_actor);
  perform 1 from public.rr_lease_loads where id=p_load_id for update;
  state_:=rr_lease_private.invoice_resend_context(p_actor,p_load_id,p_document_id,p_revision,p_sha256);
  if state_->>'status'<>'valid' then return state_; end if;
  if p_previous_claim_id is not null then
    select * into previous_ from rr_lease_private.company_invoice_resend_drafts where claim_id=p_previous_claim_id
      and owner_id=p_actor and load_id=p_load_id and document_id=p_document_id and billing_revision=p_revision and sha256=p_sha256;
    if not found or previous_.status<>'sent' then return '{"status":"review"}'; end if;
    select * into job from rr_lease_private.company_invoice_resend_drafts where previous_claim_id=p_previous_claim_id;
    if not found and exists(select from rr_lease_private.company_invoice_resend_drafts where owner_id=p_actor
      and load_id=p_load_id and created_at>previous_.created_at) then return '{"status":"review"}'; end if;
  else
    select * into job from rr_lease_private.company_invoice_resend_drafts where owner_id=p_actor and load_id=p_load_id
      order by created_at desc limit 1;
  end if;
  if job.claim_id is not null then
    if job.document_id<>p_document_id or job.billing_revision<>p_revision or job.sha256<>p_sha256 then return '{"status":"stale"}'; end if;
    if job.status='sent' then return jsonb_build_object('status','previous_sent','claim_id',job.claim_id); end if;
    if job.status='preparing' and job.created_at<=now()-interval '5 minutes' then
      update rr_lease_private.company_invoice_resend_drafts set status='review' where claim_id=job.claim_id;
      job.status:='review';
    end if;
    return jsonb_build_object('status',case when job.status='review' and job.graph_id is not null then 'checking' else job.status end,
      'claim_id',job.claim_id,'graph_id',case when job.status in ('ready','review') then job.graph_id end);
  end if;
  insert into rr_lease_private.company_invoice_resend_drafts(owner_id,load_id,document_id,billing_revision,sha256,previous_claim_id)
    values(p_actor,p_load_id,p_document_id,p_revision,p_sha256,p_previous_claim_id) returning claim_id into claim;
  return jsonb_build_object('status','claimed','claim_id',claim);
end $$;

create function public.rr_company_invoice_resend_record(p_actor uuid,p_load_id uuid,p_claim_id uuid,p_graph_id text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or coalesce(length(p_graph_id),0) not between 1 and 2048 or p_graph_id ~ '[[:cntrl:][:space:]]' then return false; end if;
  update rr_lease_private.company_invoice_resend_drafts set graph_id=p_graph_id where owner_id=p_actor
    and load_id=p_load_id and claim_id=p_claim_id and status='preparing' and (graph_id is null or graph_id=p_graph_id);
  return found;
end $$;

create function public.rr_company_invoice_resend_finish(p_actor uuid,p_load_id uuid,p_claim_id uuid,p_status text,
  p_web_link text default null,p_attachment_count integer default null)
returns text language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.company_invoice_resend_drafts; state_ jsonb;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return 'denied'; end if;
  if p_status is null or p_status not in ('ready','review','sent') then return 'invalid'; end if;
  perform rr_lease_private.step2c_lock_carrier(p_actor);
  perform 1 from public.rr_lease_loads where id=p_load_id for update;
  select * into job from rr_lease_private.company_invoice_resend_drafts where owner_id=p_actor and load_id=p_load_id and claim_id=p_claim_id for update;
  if not found then return 'review'; end if;
  if job.status='sent' then return case when p_status='sent' then 'sent' else 'previous_sent' end; end if;
  if p_status in ('ready','sent') then
    if job.graph_id is null or p_attachment_count is distinct from 1
      or coalesce(p_web_link,'')!~'^https://(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)/' then return 'review'; end if;
    state_:=rr_lease_private.invoice_resend_context(p_actor,p_load_id,job.document_id,job.billing_revision,job.sha256);
    if state_->>'status'<>'valid' then
      update rr_lease_private.company_invoice_resend_drafts set status='review' where claim_id=job.claim_id;
      return state_->>'status';
    end if;
  end if;
  update rr_lease_private.company_invoice_resend_drafts set status=p_status,checked_at=clock_timestamp(),
    web_link=case when p_status in ('ready','sent') then p_web_link else web_link end where claim_id=job.claim_id;
  return p_status;
end $$;
revoke all on function public.rr_company_invoice_resend_context(uuid,uuid,uuid,integer,text),
  public.rr_company_invoice_resend_claim(uuid,uuid,uuid,integer,text,uuid),
  public.rr_company_invoice_resend_record(uuid,uuid,uuid,text),
  public.rr_company_invoice_resend_finish(uuid,uuid,uuid,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_invoice_resend_context(uuid,uuid,uuid,integer,text),
  public.rr_company_invoice_resend_claim(uuid,uuid,uuid,integer,text,uuid),
  public.rr_company_invoice_resend_record(uuid,uuid,uuid,text),
  public.rr_company_invoice_resend_finish(uuid,uuid,uuid,text,text,integer) to service_role;

-- A later owner dispute reopens delivery for review while retaining all prior
-- acknowledgements. Only subsequent matching evidence can restore its result.
create index rr_packet_delivery_disputes on public.rr_lease_audit_events(entity_id,operator_id,created_at)
  where entity_type='load' and event_type='COMPANY_PACKET_DELIVERY_DISPUTED';
do $install$
declare fn regprocedure:='public.rr_company_billing_status(uuid[])'::regprocedure; body text; revised text;
begin
  select prosrc into strict body from pg_proc where oid=fn;
  if md5(body)<>'9fc930abf4e76b51f0346f4b162e4601' or
    (select md5(prosrc) from pg_proc where oid='public.rr_company_confirm_delivery(uuid,integer,text,text)'::regprocedure)
      <>'33bf6e7249baf51a17bb6338a80e0a31' then raise exception 'Review changed delivery evidence projection'; end if;
  revised:=replace(body,'delivery.received_at is not null and nullif(btrim(delivery.receipt_reference),'''') is not null',
    'delivery.received_at is not null and nullif(btrim(delivery.receipt_reference),'''') is not null
                    and (dispute.at is null or delivery.received_at>dispute.at)');
  revised:=replace(revised,'left join lateral (
       select bool_or(x.event_type=''COMPANY_PACKET_RECEIVED'')',
    'left join lateral (
       select max(x.created_at) at from public.rr_lease_audit_events x
       where x.entity_id=s.id and x.operator_id=s.operator_id and x.entity_type=''load''
         and x.event_type=''COMPANY_PACKET_DELIVERY_DISPUTED'' and x.after_data->>''invoice''=b.invoice_number
         and x.after_data->>''billingRevision''=delivery.revision::text
     ) dispute on true
     left join lateral (
       select bool_or(x.event_type=''COMPANY_PACKET_RECEIVED'')');
  revised:=replace(revised,'and x.after_data->>''billingRevision''=delivery.revision::text
     ) report on true',
    'and x.after_data->>''billingRevision''=delivery.revision::text
         and (dispute.at is null or x.created_at>dispute.at)
     ) report on true');
  if revised=body or position('dispute on true' in revised)=0 then raise exception 'Delivery dispute hook missing'; end if;
  execute replace(pg_get_functiondef(fn),body,revised);
end $install$;

create function public.rr_company_reopen_delivery(p_load_id uuid,p_expected_revision integer,p_reference text)
returns boolean language plpgsql security definer set search_path='' as $$
declare owner_ uuid:=auth.uid(); operator_ uuid; current_ jsonb; evidence_revision int; reference_ text:=btrim(p_reference);
begin
  if owner_ is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid or reference_ is null
    or length(reference_) not between 8 and 250 or reference_ ~ '[[:cntrl:]]' or reference_ !~ '[[:alnum:]]' then return false; end if;
  perform rr_lease_private.lock_company_team(owner_);
  select o.id into operator_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null for update of l;
  if not found then return false; end if;
  current_:=public.rr_company_billing_status(array[p_load_id])->0;
  if current_->>'status' is distinct from 'invoiced' or current_->>'source' is distinct from 'outlook'
    or p_expected_revision is distinct from (current_->>'revision')::int then return false; end if;
  select h.revision into evidence_revision from rr_lease_private.company_billing_events h
    join rr_lease_private.company_billing_events b on b.load_id=h.load_id and b.revision=p_expected_revision
      and b.carrier_user_id=h.carrier_user_id
    where h.load_id=p_load_id and h.carrier_user_id=owner_ and h.source='outlook' and h.sent_reference is not null
      and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents and h.invoiced_at=b.invoiced_at
    order by h.revision desc limit 1;
  if not found then return false; end if;
  if current_->>'firstlineDelivery'='pending' and exists(select from public.rr_lease_audit_events x
    where x.entity_id=p_load_id and x.operator_id=operator_ and x.entity_type='load'
      and x.event_type='COMPANY_PACKET_DELIVERY_DISPUTED' and x.after_data->>'invoice'=current_->>'invoice_number'
      and x.after_data->>'billingRevision'=evidence_revision::text and x.after_data->>'ownerReference'=reference_)
    then return true; end if;
  insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,db_role,after_data)
    values(operator_,'load',p_load_id,'COMPANY_PACKET_DELIVERY_DISPUTED',owner_,current_user,
      jsonb_build_object('billingRevision',evidence_revision,'invoice',current_->>'invoice_number',
        'ownerReference',reference_,'assertion','owner_disputed_receipt'));
  return true;
end $$;
revoke all on function public.rr_company_reopen_delivery(uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_reopen_delivery(uuid,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
