-- App publication and the right to attempt a single email commit together.
-- A shared copy is a draft. It has no effect on pay, approval or issuance.
begin;
set local lock_timeout='4s';

create table rr_lease_private.freight_week_deliveries(
  operator_id uuid not null,
  week_start date not null,
  revision integer not null,
  primary key(operator_id,week_start,revision),
  foreign key(operator_id,week_start,revision)
    references rr_lease_private.freight_week_drafts(operator_id,week_start,revision),
  document_id uuid not null unique,
  foreign key(operator_id,document_id) references public.rr_lease_wallet_documents(operator_id,id),
  net_cents bigint not null,
  owner_id uuid not null,
  driver_id uuid not null,
  email text not null,
  claim_id uuid not null unique,
  status text not null check(status in ('sending','accepted','retry','review')),
  published_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table rr_lease_private.freight_week_deliveries enable row level security;
revoke all on rr_lease_private.freight_week_deliveries from public,anon,authenticated,service_role;

-- The registered login, accepted invitation and verified address must agree.
-- An older shared revision is labeled separately from the current draft.
create function public.rr_company_week_delivery(p_operator_id uuid,p_week date)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  carrier constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  w jsonb; account uuid; mailbox text; previous rr_lease_private.freight_week_deliveries;
  state text; last_state text;
begin
  if auth.uid() is distinct from carrier then raise exception 'Owner required' using errcode='42501'; end if;
  w:=public.rr_company_freight_week(p_operator_id,p_week);
  select u.id,lower(u.email) into account,mailbox from public.rr_lease_operators o
    join rr_lease_private.operator_invites i on i.operator_id=o.id
    join auth.users u on u.id=o.driver_user_id and lower(u.email)=i.email
    where o.id=p_operator_id and o.carrier_user_id=carrier and o.company_archived_at is null
      and o.workspace_kind='leased' and u.id<>carrier and u.email_confirmed_at is not null
      and u.deleted_at is null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
      and u.email ~ '^[^@[:space:],;<>]+@[^@[:space:],;<>]+[.][^@[:space:],;<>]+$';
  select * into previous from rr_lease_private.freight_week_deliveries
    where operator_id=p_operator_id and week_start=p_week order by revision desc limit 1;
  last_state:=case when previous.status='sending' and previous.updated_at<=now()-interval '5 minutes'
    then 'review' else previous.status end;
  state:=case
    when account is null or w->>'eligible' is distinct from 'true' or w->>'status' is distinct from 'draft'
      or exists(select from public.rr_lease_settlement_snapshots where operator_id=p_operator_id
        and settlement_id=(w->>'settlement_id')::uuid) then 'unavailable'
    when w->>'saved_hash' is distinct from w->>'source_hash' then 'stale'
    when previous.revision=(w->>'revision')::integer and (previous.driver_id<>account or previous.email<>mailbox) then 'review'
    when previous.revision=(w->>'revision')::integer or last_state='sending' then last_state
    else 'ready' end;
  return jsonb_build_object('operator_id',p_operator_id,'week_start',p_week,'revision',w->'revision',
    'source_hash',w->>'source_hash','driver_id',account,'email',mailbox,'driver_name',w->>'driver_name',
    'status',state,'sent_revision',previous.revision,'last_status',last_state,'document_id',previous.document_id,
    'published_at',previous.published_at,'accepted_at',case when previous.status='accepted' then previous.updated_at end);
end $$;

-- The server seals its rendered statement for one use. Only the worker
-- gets the ticket. The owner's actual JWT then scopes the atomic recheck.
create table rr_lease_private.freight_week_tickets(
  ticket uuid primary key default gen_random_uuid(),
  digest bytea not null,
  expires_at timestamptz not null default clock_timestamp()+interval '90 seconds'
);
alter table rr_lease_private.freight_week_tickets enable row level security;
revoke all on rr_lease_private.freight_week_tickets from public,anon,authenticated,service_role;

create function public.rr_company_week_seal(p_actor uuid,p_operator_id uuid,p_week date,p_revision integer,
  p_source_hash text,p_driver_id uuid,p_email text,p_pdf text,p_net_cents bigint)
returns uuid language plpgsql security definer set search_path='' as $$
declare t uuid;
begin
  if p_actor is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid or p_pdf is null or length(p_pdf)>2796204
    then return null; end if;
  delete from rr_lease_private.freight_week_tickets where expires_at<=clock_timestamp();
  insert into rr_lease_private.freight_week_tickets(digest)
    values(sha256(convert_to(jsonb_build_array(p_actor,p_operator_id,p_week,p_revision,p_source_hash,
      p_driver_id,p_email,p_pdf,p_net_cents)::text,'UTF8'))) returning ticket into t;
  return t;
end $$;

create function public.rr_company_week_claim(p_ticket uuid,p_operator_id uuid,p_week date,p_revision integer,
  p_source_hash text,p_driver_id uuid,p_email text,p_pdf text,p_net_cents bigint)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  carrier constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  ctx jsonb; doc_id uuid; slot text; old_doc uuid; payload bytea; checksum text;
  new_claim uuid:=gen_random_uuid(); current_doc public.rr_lease_wallet_documents;
  job rr_lease_private.freight_week_deliveries; part integer; label text;
begin
  if auth.uid() is distinct from carrier then return '{"status":"denied"}'; end if;
  delete from rr_lease_private.freight_week_tickets where ticket=p_ticket and expires_at>clock_timestamp()
    and digest=sha256(convert_to(jsonb_build_array(carrier,p_operator_id,p_week,p_revision,p_source_hash,
      p_driver_id,p_email,p_pdf,p_net_cents)::text,'UTF8'));
  if not found then return '{"status":"denied"}'; end if;
  perform rr_lease_private.step2c_lock_carrier(carrier);
  perform 1 from public.rr_lease_operators where id=p_operator_id and carrier_user_id=carrier
    and company_archived_at is null and workspace_kind='leased' and driver_user_id=p_driver_id for update;
  if not found then return '{"status":"denied"}'; end if;
  perform 1 from public.rr_lease_settlements where operator_id=p_operator_id and week_start=p_week for update;
  -- Re-evaluate the owner's exact live source hash, including billing, after
  -- taking the same locks as Save draft. Never trust an email from the client.
  ctx:=public.rr_company_week_delivery(p_operator_id,p_week);
  if ctx->>'email' is null or ctx->>'email' is distinct from p_email
    or (ctx->>'driver_id')::uuid is distinct from p_driver_id or ctx->>'status'='unavailable'
    then return '{"status":"denied"}'; end if;
  if p_revision is distinct from (ctx->>'revision')::integer or p_source_hash is distinct from ctx->>'source_hash'
    or ctx->>'status'='stale' then return '{"status":"stale"}'; end if;
  if ctx->>'status' not in ('ready','retry') then return jsonb_build_object('status',ctx->>'status'); end if;
  slot:='settlement.'||to_char(p_week,'YYYY-MM-DD')||'.freight-office';
  select * into current_doc from public.rr_lease_wallet_documents
    where operator_id=p_operator_id and slot_key=slot and is_current for update;
  old_doc:=(ctx->>'document_id')::uuid;
  if current_doc.id is distinct from old_doc then return '{"status":"review"}'; end if;

  if ctx->>'status'='retry' then
    select * into strict job from rr_lease_private.freight_week_deliveries where operator_id=p_operator_id
      and week_start=p_week and revision=p_revision for update;
    if job.status<>'retry' or job.document_id is distinct from current_doc.id or job.net_cents is distinct from p_net_cents
      then return '{"status":"review"}'; end if;
    doc_id:=job.document_id;
    select string_agg(bytes,''::bytea order by chunk_index) into payload from rr_lease_private.wallet_chunks where document_id=doc_id;
    if encode(sha256(payload),'hex') is distinct from current_doc.sha256 then return '{"status":"review"}'; end if;
    update rr_lease_private.freight_week_deliveries set status='sending',claim_id=new_claim,updated_at=clock_timestamp()
      where claim_id=job.claim_id;
  else
    if p_pdf is null or length(p_pdf)>2796204 or p_net_cents is null or p_net_cents not between -9007199254740991 and 9007199254740991
      then return '{"status":"denied"}'; end if;
    begin payload:=decode(p_pdf,'base64');
    exception when invalid_parameter_value or invalid_text_representation then return '{"status":"denied"}'; end;
    if octet_length(payload) not between 20 and 2097152 or substring(payload from 1 for 5)<>convert_to('%PDF-','UTF8')
      or position(convert_to('%%EOF','UTF8') in substring(payload from greatest(1,octet_length(payload)-63)))=0
      then return '{"status":"denied"}'; end if;
    checksum:=encode(sha256(payload),'hex');
    if exists(select from public.rr_lease_wallet_documents where operator_id=p_operator_id and slot_key=slot and sha256=checksum)
      then return '{"status":"review"}'; end if;
    label:='Draft | '||to_char(p_week,'Mon FMDD, YYYY')||' – '||to_char(p_week+6,'Mon FMDD, YYYY')||' | '||
      case when p_net_cents<0 then '-$' else '$' end||to_char(abs(p_net_cents)::numeric/100,'FM99,999,999,999,990.00')||' net';
    doc_id:=public.rr_lease_wallet_begin(p_operator_id,slot,'other',label,
      'Weekly-Settlement-Draft-'||p_week||'-v'||p_revision||'.pdf','application/pdf',octet_length(payload),checksum,
      'company-week:'||p_operator_id||':'||p_week||':'||p_revision,'Saved owner draft '||p_source_hash,p_week,null,old_doc);
    for part in 0..((octet_length(payload)-1)/49152) loop
      perform public.rr_lease_wallet_put_chunk(doc_id,part,replace(encode(substring(payload from part*49152+1 for 49152),'base64'),chr(10),''));
    end loop;
    perform public.rr_lease_wallet_finish(doc_id);
    insert into rr_lease_private.freight_week_deliveries(operator_id,week_start,revision,document_id,net_cents,owner_id,
      driver_id,email,claim_id,status) values(p_operator_id,p_week,p_revision,doc_id,p_net_cents,carrier,p_driver_id,p_email,new_claim,'sending');
  end if;
  return jsonb_build_object('status','claimed','claim_id',new_claim,'operator_id',p_operator_id,'week_start',p_week,
    'revision',p_revision,'driver_id',p_driver_id,'email',p_email,'document_id',doc_id,'net_cents',p_net_cents,
    'pdf',replace(encode(payload,'base64'),chr(10),''));
end $$;

create function public.rr_company_week_finish(p_claim_id uuid,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_status is null or p_status not in ('accepted','retry','review') then return false; end if;
  update rr_lease_private.freight_week_deliveries set status=p_status,updated_at=clock_timestamp()
    where claim_id=p_claim_id and status='sending';
  return found;
end $$;

revoke all on function public.rr_company_week_delivery(uuid,date),
  public.rr_company_week_seal(uuid,uuid,date,integer,text,uuid,text,text,bigint),
  public.rr_company_week_claim(uuid,uuid,date,integer,text,uuid,text,text,bigint),
  public.rr_company_week_finish(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_week_delivery(uuid,date),
  public.rr_company_week_claim(uuid,uuid,date,integer,text,uuid,text,text,bigint) to authenticated;
grant execute on function public.rr_company_week_seal(uuid,uuid,date,integer,text,uuid,text,text,bigint),
  public.rr_company_week_finish(uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
