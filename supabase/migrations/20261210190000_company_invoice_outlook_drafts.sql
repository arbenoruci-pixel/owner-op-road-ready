-- An Outlook draft is an unsent working copy. These records never advance
-- invoice, factoring, settlement or delivery status.
begin;
set local lock_timeout='4s';

alter table rr_lease_private.operator_mail_sender
  add column invoice_drafts_consent boolean not null default false;

create function public.rr_operator_mail_save_drafts(p_sender text,p_subject text,p_refresh text,p_revision uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if lower(p_sender) is distinct from 'nartaexpress@hotmail.com' then return false; end if;
  if public.rr_operator_mail_save(p_sender,p_subject,p_refresh,p_revision) is not true then return false; end if;
  update rr_lease_private.operator_mail_sender set invoice_drafts_consent=true
    where singleton and sender_email='nartaexpress@hotmail.com' and subject_id=p_subject;
  return found;
end $$;

create function public.rr_office_invoice_draft_grant()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('sender',s.sender_email,'subject',s.subject_id,'revision',s.revision,
    'refresh',v.decrypted_secret,'drafts',true)
  from rr_lease_private.operator_mail_sender s join vault.decrypted_secrets v on v.id=s.grant_id
  where s.singleton and s.sender_email='nartaexpress@hotmail.com' and s.invoice_drafts_consent
    and rr_lease_private.pod_office_mail_carrier() is not null;
$$;
revoke all on function public.rr_operator_mail_save_drafts(text,text,text,uuid),
  public.rr_office_invoice_draft_grant() from public,anon,authenticated,service_role;
grant execute on function public.rr_operator_mail_save_drafts(text,text,text,uuid),
  public.rr_office_invoice_draft_grant() to service_role;

create table rr_lease_private.company_invoice_drafts (
  claim_id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id),
  owner_id uuid not null,
  manifest_sha256 text not null check(manifest_sha256 ~ '^[a-f0-9]{64}$'),
  packet jsonb not null,
  attachments jsonb not null,
  status text not null default 'preparing' check(status in ('preparing','ready','review')),
  graph_id text,
  web_link text,
  attachment_count integer,
  created_at timestamptz not null default clock_timestamp(),
  checked_at timestamptz,
  unique(owner_id,load_id)
);
alter table rr_lease_private.company_invoice_drafts enable row level security;
revoke all on rr_lease_private.company_invoice_drafts from public,anon,authenticated,service_role;

-- Read the same evidence and billing guards as direct sending without claiming
-- a send or creating a billing event. The full reviewed source manifest stays
-- required even when the owner chooses fewer email attachments.
create function rr_lease_private.invoice_draft_check(p_actor uuid,p_load_id uuid,p_packet jsonb,p_attachments jsonb)
returns text language plpgsql stable security invoker set search_path='' as $$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  trip public.rr_lease_loads; billing rr_lease_private.company_billing_events;
  inv text; draft jsonb; a jsonb; src jsonb; doc public.rr_lease_documents;
  scan rr_lease_private.company_scan_versions; ids text[]:='{}'; n integer:=0;
  expected_hash text; expected_type text; expected_bytes integer;
begin
  if p_actor is distinct from owner_ then return 'denied'; end if;
  select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null;
  if not found then return 'denied'; end if;
  inv:='NEX-'||trip.load_number;
  if trip.status not in ('delivered','closed') or trip.cancelled_at is not null or trip.actual_delivery_date is null
    or trip.actual_delivery_date>(now() at time zone 'America/Chicago')::date
    or trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
    or nullif(btrim(trip.broker_name),'') is null or coalesce(trip.load_number,'')!~'^[A-Za-z0-9._-]{1,60}$'
    or trip.load_number ~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
    or p_packet->>'number' is distinct from inv
    or p_packet->>'date' is distinct from to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')
    or coalesce(trip.gross_cents,0)<=0 or p_packet->>'grossCents' is distinct from trip.gross_cents::text
    or coalesce(p_packet->>'freightCents','') !~ '^[1-9][0-9]{0,11}$'
    or coalesce(p_packet->>'totalCents','') !~ '^[1-9][0-9]{0,11}$' then return 'stale'; end if;
  select * into billing from rr_lease_private.current_company_billing where load_id=trip.id;
  if coalesce(billing.status,'none')<>'none' or billing.invoice_number is not null
    or exists(select from rr_lease_private.current_company_billing b
      where b.carrier_user_id=owner_ and upper(b.invoice_number)=upper(inv))
    or exists(select from public.rr_lease_factoring f join public.rr_lease_loads l on l.id=f.load_id
      join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=owner_
      and (f.load_id=trip.id or upper(f.invoice_no)=upper(inv)))
    or exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind='invoice' and d.is_current)
    or exists(select from rr_lease_private.company_packet_attempts a where a.owner_id=owner_ and a.status<>'retry'
      and (a.load_id=trip.id or upper(a.invoice_number)=upper(inv))) then return 'invoiced'; end if;
  if coalesce(billing.revision,0)::text is distinct from p_packet->>'revision'
    or (billing.amount_cents is not null and billing.amount_cents<>trip.gross_cents)
    or exists(select from rr_lease_private.invoice_requests where load_id=trip.id and status='sending')
    or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
        where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null))
    or (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)'))
      is distinct from 'e62a8bd3e02b079727eee0ecf44360ae' then return 'stale'; end if;
  draft:=rr_lease_private.packet_draft(owner_,null,1,trip.id)->0;
  if draft->>'status' is distinct from 'ready' or draft->>'gross_cents' is distinct from trip.gross_cents::text
    or draft->'blocking_reasons' is distinct from '[]'::jsonb
    or rr_lease_private.packet_sources_ok(trip,owner_,draft,p_packet) is not true then return 'stale'; end if;
  if jsonb_typeof(p_attachments) is distinct from 'array' or jsonb_array_length(p_attachments) not between 1 and 20
    then return 'invalid'; end if;
  for a in select * from jsonb_array_elements(p_attachments) loop
    n:=n+1;
    if coalesce(a->>'id','')='' or a->>'id'=any(ids)
      or coalesce(a->>'sha256','')!~'^[a-f0-9]{64}$'
      or coalesce(a->>'bytes','')!~'^[1-9][0-9]{0,8}$' then return 'invalid'; end if;
    ids:=array_append(ids,a->>'id');
    if a->>'id'='invoice' then
      if a->>'kind' is distinct from 'invoice' or a->>'type' is distinct from 'application/pdf'
        then return 'invalid'; end if;
      continue;
    end if;
    select s into src from jsonb_array_elements(p_packet->'sources') s where s->>'id'=a->>'id';
    if src is null then return 'invalid'; end if;
    if a->>'id' ~ '^local-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
      if a->>'kind' is distinct from 'supporting' or a->>'sha256' is distinct from src->>'sha256'
        or not exists(select from jsonb_array_elements(p_packet->'receipts') r where r->>'docId'=a->>'id')
        then return 'stale'; end if;
      continue;
    end if;
    select * into doc from public.rr_lease_documents where id=(a->>'id')::uuid and load_id=trip.id
      and is_ready and is_current;
    if not found or a->>'kind' is distinct from doc.kind then return 'stale'; end if;
    select * into scan from rr_lease_private.company_scan_versions v where v.document_id=doc.id
      and v.load_id=trip.id and v.carrier_user_id=owner_ and v.original_sha256=doc.sha256
      order by v.revision desc limit 1;
    expected_hash:=coalesce(scan.sha256,doc.sha256);
    expected_type:=case when scan.sha256 is not null then 'application/pdf' else doc.mime_type end;
    expected_bytes:=coalesce(scan.byte_size,doc.byte_size);
    if a->>'sha256' is distinct from expected_hash or a->>'type' is distinct from expected_type
      or (a->>'bytes')::integer is distinct from expected_bytes then return 'stale'; end if;
  end loop;
  if not ('invoice'=any(ids)) or (select sum((x->>'bytes')::bigint) from jsonb_array_elements(p_attachments) x)>18874368
    then return 'invalid'; end if;
  return 'valid';
exception when invalid_text_representation or numeric_value_out_of_range then return 'invalid';
end $$;
revoke all on function rr_lease_private.invoice_draft_check(uuid,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create function public.rr_company_invoice_draft_claim(p_actor uuid,p_load_id uuid,p_manifest_sha256 text,
  p_packet jsonb,p_attachments jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare status_ text; job rr_lease_private.company_invoice_drafts; claim uuid;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    then return '{"status":"denied"}'; end if;
  if coalesce(p_manifest_sha256,'')!~'^[a-f0-9]{64}$' then return '{"status":"invalid"}'; end if;
  perform rr_lease_private.step2c_lock_carrier(p_actor);
  perform 1 from public.rr_lease_loads where id=p_load_id for update;
  status_:=rr_lease_private.invoice_draft_check(p_actor,p_load_id,p_packet,p_attachments);
  if status_<>'valid' then return jsonb_build_object('status',status_); end if;
  select * into job from rr_lease_private.company_invoice_drafts where owner_id=p_actor and load_id=p_load_id for update;
  if found then
    if job.manifest_sha256<>p_manifest_sha256 or job.packet is distinct from p_packet
      or job.attachments is distinct from p_attachments then return '{"status":"review"}'; end if;
    if job.status='preparing' and job.created_at<=now()-interval '5 minutes' then
      update rr_lease_private.company_invoice_drafts set status='review' where claim_id=job.claim_id;
      return '{"status":"review"}';
    end if;
    -- A known draft may be checked after a lost readback response. Recovery
    -- only reads the existing message; it cannot create or upload another copy.
    return jsonb_build_object('status',case when job.status='review' and job.graph_id is not null
      then 'checking' else job.status end,'claim_id',job.claim_id,
      'graph_id',case when job.status in ('ready','review') then job.graph_id end);
  end if;
  insert into rr_lease_private.company_invoice_drafts(load_id,owner_id,manifest_sha256,packet,attachments)
    values(p_load_id,p_actor,p_manifest_sha256,p_packet,p_attachments) returning claim_id into claim;
  return jsonb_build_object('status','claimed','claim_id',claim);
end $$;

create function public.rr_company_invoice_draft_record(p_actor uuid,p_load_id uuid,p_claim_id uuid,
  p_manifest_sha256 text,p_graph_id text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or coalesce(length(p_graph_id),0) not between 1 and 2048 then return false; end if;
  update rr_lease_private.company_invoice_drafts set graph_id=p_graph_id where owner_id=p_actor
    and load_id=p_load_id and claim_id=p_claim_id and manifest_sha256=p_manifest_sha256
    and status='preparing' and (graph_id is null or graph_id=p_graph_id);
  return found;
end $$;

create function public.rr_company_invoice_draft_finish(p_actor uuid,p_load_id uuid,p_claim_id uuid,
  p_manifest_sha256 text,p_status text,p_web_link text default null,p_attachment_count integer default null)
returns text language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.company_invoice_drafts; state_ text;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return 'denied'; end if;
  if p_status is null or p_status not in ('ready','review') then return 'invalid'; end if;
  perform rr_lease_private.step2c_lock_carrier(p_actor);
  perform 1 from public.rr_lease_loads where id=p_load_id for update;
  select * into job from rr_lease_private.company_invoice_drafts where owner_id=p_actor
    and load_id=p_load_id and claim_id=p_claim_id and manifest_sha256=p_manifest_sha256 for update;
  if not found then return 'review'; end if;
  if p_status='ready' then
    if job.graph_id is null or p_attachment_count is distinct from jsonb_array_length(job.attachments)
      or coalesce(p_web_link,'')!~'^https://(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)/'
      then return 'review'; end if;
    state_:=rr_lease_private.invoice_draft_check(p_actor,p_load_id,job.packet,job.attachments);
    if state_<>'valid' then
      update rr_lease_private.company_invoice_drafts set status='review' where claim_id=job.claim_id;
      return state_;
    end if;
  end if;
  update rr_lease_private.company_invoice_drafts set status=p_status,checked_at=clock_timestamp(),
    web_link=case when p_status='ready' then p_web_link else web_link end,
    attachment_count=case when p_status='ready' then p_attachment_count else attachment_count end
    where claim_id=job.claim_id;
  return p_status;
end $$;
revoke all on function public.rr_company_invoice_draft_claim(uuid,uuid,text,jsonb,jsonb),
  public.rr_company_invoice_draft_record(uuid,uuid,uuid,text,text),
  public.rr_company_invoice_draft_finish(uuid,uuid,uuid,text,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_invoice_draft_claim(uuid,uuid,text,jsonb,jsonb),
  public.rr_company_invoice_draft_record(uuid,uuid,uuid,text,text),
  public.rr_company_invoice_draft_finish(uuid,uuid,uuid,text,text,text,integer) to service_role;
notify pgrst,'reload schema';
commit;
