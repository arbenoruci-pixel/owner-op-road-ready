-- Company members may edit one-time costs on a verified Relay draft only.
-- The original report, quoted gross, regular charges and recovery stay fixed.
begin;
set local lock_timeout='4s';

-- Provisioned separately from this migration. Never store key material in Git.
create table rr_lease_private.relay_draft_signing_keys (
  key_id text primary key check(key_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  secret bytea not null check(octet_length(secret)=32),
  is_active boolean not null default true, created_at timestamptz not null default clock_timestamp()
);
alter table rr_lease_private.relay_draft_signing_keys enable row level security;
revoke all on rr_lease_private.relay_draft_signing_keys from public,anon,authenticated,service_role;

create table rr_lease_private.relay_draft_cost_revisions (
  operator_id uuid not null references public.rr_lease_operators(id),
  report_id uuid not null, revision integer not null check(revision>0),
  previous_draft_id uuid not null, draft_id uuid not null,
  request_id uuid not null, request_hash text not null check(request_hash ~ '^[a-f0-9]{64}$'),
  actor uuid not null, extras jsonb not null check(jsonb_typeof(extras)='array'),
  net_cents bigint not null, saved_at timestamptz not null default clock_timestamp(),
  primary key(operator_id,report_id,revision), unique(operator_id,request_id),
  foreign key(operator_id,report_id) references public.rr_lease_wallet_documents(operator_id,id),
  foreign key(operator_id,previous_draft_id) references public.rr_lease_wallet_documents(operator_id,id),
  foreign key(operator_id,draft_id) references public.rr_lease_wallet_documents(operator_id,id)
);
alter table rr_lease_private.relay_draft_cost_revisions enable row level security;
revoke all on rr_lease_private.relay_draft_cost_revisions from public,anon,authenticated,service_role;

create function rr_lease_private.relay_cost_items(p_items jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare item jsonb; result jsonb:='[]'; cleaned jsonb; ids uuid[]:='{}'; refs text[]:='{}';
  item_id uuid; kind text; amount bigint; description text; reference text;
begin
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>20 then
    raise exception 'Use up to 20 one-time items.' using errcode='22023'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item)<>'object' or item-array['id','kind','description','amountCents','reference']<>'{}' then
      raise exception 'Invalid item fields.' using errcode='22023'; end if;
    if coalesce(item->>'id','') !~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$'
      or jsonb_typeof(item->'amountCents') is distinct from 'number'
      or coalesce(item->>'amountCents','') !~ '^[0-9]{1,9}$'
      or jsonb_typeof(item->'description') is distinct from 'string'
      or (item ? 'reference' and jsonb_typeof(item->'reference') is distinct from 'string') then
      raise exception 'Each item needs an amount and reason.' using errcode='22023'; end if;
    item_id:=(item->>'id')::uuid; kind:=item->>'kind'; amount:=(item->>'amountCents')::bigint;
    description:=btrim(item->>'description'); reference:=regexp_replace(btrim(coalesce(item->>'reference','')),'[[:space:]]+',' ','g');
    if kind is null or kind not in ('other','eld','drug_test','advance','credit') or amount not between 1 and 100000000
      or length(description) not between 1 and 160 or length(reference)>120
      or description ~ '[[:cntrl:]]' or reference ~ '[[:cntrl:]]' then
      raise exception 'Check the item type, amount and reason.' using errcode='22023'; end if;
    if item_id=any(ids) or (reference<>'' and lower(reference)=any(refs)) then
      raise exception 'duplicate' using errcode='23505'; end if;
    ids:=array_append(ids,item_id); if reference<>'' then refs:=array_append(refs,lower(reference)); end if;
    cleaned:=jsonb_build_object('id',item_id,'kind',kind,'description',description,'amountCents',amount,'reference',reference);
    result:=result||jsonb_build_array(cleaned);
  end loop;
  return result;
end $$;

-- Every public entry point supplies the real auth.uid(). The final commit
-- additionally requires a server attestation for its exact PDF and amounts.
create function rr_lease_private.relay_cost_actor_access(p_owner uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select p_actor is not null and exists(select from auth.users u where u.id=p_actor
    and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=now())) and rr_lease_private.activation_scope_allows(p_owner,p_actor) and
    (p_actor=p_owner or exists(select from rr_lease_private.company_admin_memberships m
      where m.owner_id=p_owner and m.member_id=p_actor and m.status='active'
      and not exists(select from public.rr_lease_operators o where o.carrier_user_id=p_actor)));
$$;

create function rr_lease_private.relay_draft_cost_context(p_operator_id uuid,p_report_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.rr_lease_operators; w rr_lease_private.relay_weeks;
  r public.rr_lease_wallet_documents; d public.rr_lease_wallet_documents;
  saved rr_lease_private.relay_draft_cost_revisions; base jsonb; model jsonb;
  revision integer:=0; extras jsonb:='[]'; net bigint; q jsonb;
  unavailable jsonb:='{"editable":false,"reason":"This historical statement is read-only. Open a current verified Relay draft to add costs."}';
begin
  select * into o from public.rr_lease_operators where id=p_operator_id and workspace_kind='leased'
    and company_archived_at is null and rr_lease_private.relay_cost_actor_access(carrier_user_id,p_actor);
  if not found then raise exception 'Company draft access required' using errcode='42501'; end if;
  select * into r from public.rr_lease_wallet_documents where operator_id=o.id and id=p_report_id
    and is_current and is_ready and category='other' and mime_type='application/pdf' and slot_key like 'relay.statement.%';
  if not found then raise exception 'Current Relay report required' using errcode='42501'; end if;
  unavailable:=unavailable||jsonb_build_object('operatorId',o.id,'reportId',r.id);
  select * into w from rr_lease_private.relay_weeks where operator_id=o.id and report_id=r.id;
  if not found then return unavailable; end if;
  select * into d from public.rr_lease_wallet_documents where operator_id=o.id and id=w.draft_id
    and is_current and is_ready and category='other' and mime_type='application/pdf';
  if not found or r.slot_key<>'relay.statement.'||lower(w.invoice_id)
    or d.slot_key<>'settlement.'||(w.period_start+6)||'.'||lower(w.invoice_id)
    or d.title !~ '^Draft [|] ' or d.file_name !~ '^Amazon-Settlement-Draft-[0-9]{4}-[0-9]{2}-[0-9]{2}[.]pdf$'
    or exists(select from public.rr_lease_settlements where operator_id=o.id and week_start=w.period_start+1)
    then return unavailable||jsonb_build_object('reason','This statement is locked. Its recorded amounts cannot be changed.'); end if;
  select * into saved from rr_lease_private.relay_draft_cost_revisions where operator_id=o.id and report_id=r.id
    order by revision desc limit 1;
  if saved.revision is not null then
    if saved.draft_id<>d.id then return unavailable||jsonb_build_object('reason','The draft changed outside this editor. Review the current statement.'); end if;
    revision:=saved.revision; extras:=saved.extras;
  end if;
  q:=w.quote;
  if q->>'invoiceId' is distinct from w.invoice_id or q->>'operatorId' is distinct from o.id::text
    or q->>'periodStart' is distinct from w.period_start::text or q->>'periodEnd' is distinct from (w.period_start+6)::text
    or q->>'workbookSha' is distinct from w.workbook_sha then return unavailable; end if;
  base:=jsonb_build_object('grossCents',(q->>'grossCents')::bigint,'feeCents',(q->>'feeCents')::bigint,
    'insuranceCents',(q->>'insuranceCents')::bigint,'eldCents',(q->>'eldCents')::bigint,
    'recoveryCents',(q->>'recoveryCents')::bigint,'netCents',(q->>'netCents')::bigint);
  if (base->>'netCents')::bigint is distinct from (base->>'grossCents')::bigint-(base->>'feeCents')::bigint-
    (base->>'insuranceCents')::bigint-(base->>'eldCents')::bigint-(base->>'recoveryCents')::bigint then return unavailable; end if;
  select (base->>'netCents')::bigint+coalesce(sum(case when x->>'kind'='credit' then 1 else -1 end*(x->>'amountCents')::bigint),0)
    into net from jsonb_array_elements(extras) x;
  if saved.revision is not null and net<>saved.net_cents then return unavailable; end if;
  model:=jsonb_build_object('editable',true,'operatorId',o.id,'reportId',r.id,'draftId',d.id,'revision',revision,
    'invoiceId',w.invoice_id,'periodStart',w.period_start,'periodEnd',w.period_start+6,'base',base,'extras',extras,'netCents',net,
    'quote',q,'report',jsonb_build_object('id',r.id,'sha256',r.sha256,'byteSize',r.byte_size,'chunkCount',r.chunk_count),
    'draftSha',d.sha256,'draftSlot',d.slot_key,'draftIssuedOn',d.issued_on);
  return model||jsonb_build_object('stamp',encode(sha256(convert_to(model::text,'UTF8')),'hex'));
end $$;

create function rr_lease_private.relay_cost_request_hash(p_operator_id uuid,p_report_id uuid,p_draft_id uuid,
  p_revision integer,p_stamp text,p_request_id uuid,p_items jsonb)
returns text language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_object('operatorId',p_operator_id,'reportId',p_report_id,'draftId',p_draft_id,
    'revision',p_revision,'stamp',p_stamp,'requestId',p_request_id,'extras',p_items)::text,'UTF8')),'hex');
$$;

create function public.rr_company_relay_draft_costs(p_operator_id uuid,p_report_id uuid)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.relay_draft_cost_context(p_operator_id,p_report_id,auth.uid());
$$;

create function rr_lease_private.save_relay_draft_costs(p_actor uuid,p_operator_id uuid,p_report_id uuid,p_draft_id uuid,
  p_revision integer,p_stamp text,p_request_id uuid,p_extras jsonb,p_pdf text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.rr_lease_operators; current_model jsonb; items jsonb; request_hash text;
  prior rr_lease_private.relay_draft_cost_revisions; net bigint; next_revision integer; bytes bytea;
  doc uuid; digest text; part integer; day date; label text;
begin
  select * into o from public.rr_lease_operators where id=p_operator_id and workspace_kind='leased'
    and company_archived_at is null and rr_lease_private.relay_cost_actor_access(carrier_user_id,p_actor);
  if not found then raise exception 'Company draft access required' using errcode='42501'; end if;
  -- This is the same carrier row locked by the import and membership routines.
  perform from public.rr_lease_operators where workspace_kind='carrier' and carrier_user_id=o.carrier_user_id for update;
  if not found then raise exception 'Company draft access required' using errcode='42501'; end if;
  perform from public.rr_lease_operators where id=o.id for update;
  if not rr_lease_private.relay_cost_actor_access(o.carrier_user_id,p_actor) then
    raise exception 'Company draft access required' using errcode='42501'; end if;
  perform from rr_lease_private.relay_weeks where operator_id=o.id and report_id=p_report_id for update;
  current_model:=rr_lease_private.relay_draft_cost_context(o.id,p_report_id,p_actor);
  if (current_model->>'editable')::boolean is not true then raise exception 'locked' using errcode='55000'; end if;
  if p_request_id is null or p_draft_id is null or p_revision is null or p_revision<0
    or p_stamp is null or p_stamp !~ '^[a-f0-9]{64}$' then raise exception 'Invalid draft request' using errcode='22023'; end if;
  items:=rr_lease_private.relay_cost_items(p_extras);
  request_hash:=rr_lease_private.relay_cost_request_hash(o.id,p_report_id,p_draft_id,p_revision,p_stamp,p_request_id,items);
  select * into prior from rr_lease_private.relay_draft_cost_revisions where operator_id=o.id and request_id=p_request_id;
  if found then
    if prior.request_hash<>request_hash then raise exception 'duplicate' using errcode='23505'; end if;
    if prior.draft_id::text<>current_model->>'draftId' then raise exception 'stale' using errcode='40001'; end if;
    return current_model||jsonb_build_object('status','existing');
  end if;
  if p_draft_id::text<>current_model->>'draftId' or p_revision<>(current_model->>'revision')::integer
    or p_stamp<>current_model->>'stamp' then raise exception 'stale' using errcode='40001'; end if;
  if items=current_model->'extras' then return current_model||jsonb_build_object('status','existing'); end if;
  if exists(select from jsonb_array_elements(items) proposed join (
      select distinct on(report_id) report_id,extras from rr_lease_private.relay_draft_cost_revisions
      where operator_id=o.id and report_id<>p_report_id order by report_id,revision desc
    ) other_week on true cross join lateral jsonb_array_elements(other_week.extras) other_item
    where proposed->>'id'=other_item->>'id' or (proposed->>'reference'<>'' and lower(proposed->>'reference')=lower(other_item->>'reference')))
    then raise exception 'duplicate' using errcode='23505'; end if;
  select (current_model#>>'{base,netCents}')::bigint+coalesce(sum(case when x->>'kind'='credit' then 1 else -1 end*(x->>'amountCents')::bigint),0)
    into net from jsonb_array_elements(items) x;
  -- A preview holds no state. The final save repeats every check under the locks.
  if p_pdf is null then return current_model||jsonb_build_object('status','preview','extras',items,'netCents',net,'requestHash',request_hash); end if;
  if length(p_pdf)>5592408 then raise exception 'PDF too large' using errcode='22023'; end if;
  bytes:=decode(p_pdf,'base64');
  if octet_length(bytes) not between 20 and 4194304 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8')
    or position(convert_to('%%EOF','UTF8') in substring(bytes from greatest(1,octet_length(bytes)-63)))=0 then
    raise exception 'Invalid draft PDF' using errcode='22023'; end if;
  next_revision:=p_revision+1; digest:=encode(sha256(bytes),'hex');
  day:=greatest((now() at time zone 'America/Chicago')::date,(current_model->>'draftIssuedOn')::date);
  label:=to_char((current_model->>'periodStart')::date,'Mon FMDD, YYYY')||' – '||to_char((current_model->>'periodEnd')::date,'Mon FMDD, YYYY');
  doc:=public.rr_lease_wallet_begin(o.id,current_model->>'draftSlot','other','Draft | '||label||' · '||
    case when net<0 then '-$' else '$' end||to_char(abs(net)::numeric/100,'FM99,999,999,990.00')||' net',
    'Amazon-Settlement-Draft-'||(current_model->>'periodEnd')||'.pdf','application/pdf',octet_length(bytes),digest,
    'relay-costs:'||o.id||':'||p_report_id||':'||p_request_id,
    'One-time draft costs confirmed by company member '||p_actor||'. Original report '||p_report_id||' SHA-256 '||
      (current_model#>>'{report,sha256}')||'. Revision '||next_revision,day,null,p_draft_id);
  for part in 0..((octet_length(bytes)-1)/49152) loop
    perform public.rr_lease_wallet_put_chunk(doc,part,translate(encode(substring(bytes from part*49152+1 for 49152),'base64'),E'\n\r',''));
  end loop;
  perform public.rr_lease_wallet_finish(doc);
  if not exists(select from public.rr_lease_wallet_documents where id=doc and operator_id=o.id and is_current and is_ready
    and sha256=digest and replaces=p_draft_id) then raise exception 'Draft replacement not verified'; end if;
  insert into rr_lease_private.relay_draft_cost_revisions(operator_id,report_id,revision,previous_draft_id,draft_id,
    request_id,request_hash,actor,extras,net_cents) values(o.id,p_report_id,next_revision,p_draft_id,doc,p_request_id,request_hash,p_actor,items,net);
  -- Keep the import's exact source quote and recovery allocation. Only its live draft pointer moves.
  update rr_lease_private.relay_weeks set draft_id=doc where operator_id=o.id and report_id=p_report_id and draft_id=p_draft_id;
  if not found then raise exception 'stale' using errcode='40001'; end if;
  return rr_lease_private.relay_draft_cost_context(o.id,p_report_id,p_actor)||jsonb_build_object('status','saved');
end $$;

-- Browser preflight accepts amounts, never PDF bytes or a chosen actor. It does
-- not write. A public RPC cannot replace a financial PDF with arbitrary bytes.
create function public.rr_company_relay_save_draft_costs(p_operator_id uuid,p_report_id uuid,p_draft_id uuid,
  p_revision integer,p_stamp text,p_request_id uuid,p_extras jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select carrier_user_id into owner_id from public.rr_lease_operators where id=p_operator_id
    and rr_lease_private.company_access(carrier_user_id,auth.uid());
  if owner_id is null then raise exception 'Company draft access required' using errcode='42501'; end if;
  perform rr_lease_private.lock_company_team(owner_id);
  return rr_lease_private.save_relay_draft_costs(auth.uid(),p_operator_id,p_report_id,p_draft_id,p_revision,p_stamp,p_request_id,p_extras,null);
end $$;

-- The Next route verifies the bearer, reopens the exact stored workbook and
-- renders a canonical PDF. Its scoped HMAC binds the actor, request and bytes;
-- knowing a browser token does not allow an arbitrary financial PDF upload.
create function public.rr_company_relay_commit_draft_costs(p_operator_id uuid,p_report_id uuid,p_draft_id uuid,
  p_revision integer,p_stamp text,p_request_id uuid,p_extras jsonb,p_pdf text,p_key_id text,p_expires_at bigint,p_signature text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); items jsonb; request_hash text; secret bytea; bytes bytea; pdf_hash text; message text; expected text;
  now_epoch bigint:=floor(extract(epoch from clock_timestamp()))::bigint;
begin
  if actor is null or p_key_id is null or p_signature is null or p_signature !~ '^[a-f0-9]{64}$'
    or p_expires_at is null or p_expires_at<=now_epoch or p_expires_at>now_epoch+300
    or p_pdf is null or length(p_pdf)>5592408 then raise exception 'Draft authorization required' using errcode='42501'; end if;
  -- Deny unauthorized actors before looking up signing material.
  perform rr_lease_private.relay_draft_cost_context(p_operator_id,p_report_id,actor);
  items:=rr_lease_private.relay_cost_items(p_extras);
  request_hash:=rr_lease_private.relay_cost_request_hash(p_operator_id,p_report_id,p_draft_id,p_revision,p_stamp,p_request_id,items);
  bytes:=decode(p_pdf,'base64'); pdf_hash:=encode(sha256(bytes),'hex');
  select k.secret into secret from rr_lease_private.relay_draft_signing_keys k where k.key_id=p_key_id and k.is_active;
  if secret is null then raise exception 'Draft authorization required' using errcode='42501'; end if;
  message:='rr-relay-draft-costs-v1'||E'\n'||p_key_id||E'\n'||actor||E'\n'||request_hash||E'\n'||pdf_hash||E'\n'||p_expires_at;
  expected:=encode(extensions.hmac(convert_to(message,'UTF8'),secret,'sha256'),'hex');
  if expected is distinct from p_signature then raise exception 'Draft authorization required' using errcode='42501'; end if;
  return rr_lease_private.save_relay_draft_costs(actor,p_operator_id,p_report_id,p_draft_id,p_revision,p_stamp,p_request_id,items,p_pdf);
end;
$$;

revoke all on function rr_lease_private.relay_cost_items(jsonb),rr_lease_private.relay_cost_actor_access(uuid,uuid),
  rr_lease_private.relay_draft_cost_context(uuid,uuid,uuid),
  rr_lease_private.relay_cost_request_hash(uuid,uuid,uuid,integer,text,uuid,jsonb),
  rr_lease_private.save_relay_draft_costs(uuid,uuid,uuid,uuid,integer,text,uuid,jsonb,text),
  public.rr_company_relay_draft_costs(uuid,uuid),
  public.rr_company_relay_save_draft_costs(uuid,uuid,uuid,integer,text,uuid,jsonb),
  public.rr_company_relay_commit_draft_costs(uuid,uuid,uuid,integer,text,uuid,jsonb,text,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_relay_draft_costs(uuid,uuid),
  public.rr_company_relay_save_draft_costs(uuid,uuid,uuid,integer,text,uuid,jsonb),
  public.rr_company_relay_commit_draft_costs(uuid,uuid,uuid,integer,text,uuid,jsonb,text,text,bigint,text) to authenticated;
notify pgrst,'reload schema';
commit;
