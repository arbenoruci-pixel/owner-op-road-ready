begin;
set local lock_timeout='4s';

-- Correct the pickup role without rewriting an original, its chunks, or the
-- driver's immutable upload/retry receipt. Every change has its own actor/time.
create table rr_lease_private.pickup_attachment_classifications (
  document_id uuid primary key references public.rr_lease_documents(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id),
  stop_key text not null,
  attachment_kind text not null check (attachment_kind in ('bol','cargo','seal')),
  actor uuid not null references auth.users(id),
  changed_at timestamptz not null default clock_timestamp()
);
create table rr_lease_private.pickup_attachment_classification_audit (
  id bigint generated always as identity primary key,
  document_id uuid not null references public.rr_lease_documents(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id),
  stop_key text not null,
  previous_kind text not null check (previous_kind in ('bol','cargo','seal')),
  attachment_kind text not null check (attachment_kind in ('bol','cargo','seal')),
  actor uuid not null references auth.users(id),
  changed_at timestamptz not null default clock_timestamp(),
  check (previous_kind<>attachment_kind)
);
alter table rr_lease_private.pickup_attachment_classifications enable row level security;
alter table rr_lease_private.pickup_attachment_classification_audit enable row level security;
revoke all on rr_lease_private.pickup_attachment_classifications,
  rr_lease_private.pickup_attachment_classification_audit from public,anon,authenticated,service_role;
revoke all on sequence rr_lease_private.pickup_attachment_classification_audit_id_seq from public,anon,authenticated,service_role;

-- These private views keep the existing composite shape, including every
-- original byte/hash/path/time field. Scalar lookups preserve row locking on
-- the underlying document when an existing mail function uses FOR SHARE.
create view rr_lease_private.pickup_effective_documents with (security_invoker=true) as
  select (jsonb_populate_record(d,coalesce((
    select jsonb_build_object('kind',case when c.attachment_kind='bol' then 'bol' else 'supporting' end)
    from rr_lease_private.pickup_attachment_classifications c
    where c.document_id=d.id and c.load_id=d.load_id
  ),'{}'::jsonb))).* from public.rr_lease_documents d;
create view rr_lease_private.pickup_effective_filings with (security_invoker=true) as
  select (jsonb_populate_record(f,coalesce((
    select jsonb_build_object('attachment_kind',c.attachment_kind)
    from rr_lease_private.pickup_attachment_classifications c
    where c.document_id=f.document_id and c.stop_key=f.stop_key
  ),'{}'::jsonb))).* from rr_lease_private.pickup_bol_filings f;
revoke all on rr_lease_private.pickup_effective_documents,
  rr_lease_private.pickup_effective_filings from public,anon,authenticated,service_role;

create function rr_lease_private.pickup_classified_receipt(p_result jsonb,p_submitted_kind text)
returns jsonb language sql volatile set search_path='' as $$
  select to_jsonb(d)||jsonb_build_object('attachment_kind',coalesce(c.attachment_kind,p_submitted_kind),
    'submitted_attachment_kind',p_submitted_kind)
  from rr_lease_private.pickup_effective_documents d
  left join rr_lease_private.pickup_attachment_classifications c on c.document_id=d.id and c.load_id=d.load_id
  where d.id=(p_result->>'id')::uuid and d.load_id=(p_result->>'load_id')::uuid
$$;
revoke all on function rr_lease_private.pickup_classified_receipt(jsonb,text) from public,anon,authenticated,service_role;

-- Read the effective role in every existing pickup BOL consumer. Preserve
-- their deployed access, rejection, route, arrival, receipt and mail checks.
-- The table row type and original document trigger remain unchanged.
do $migration$
declare item record; definition text; changed text; matches integer;
begin
  for item in select * from (values
    ('public.rr_pickup_attachments(uuid,text)',1),
    ('rr_lease_private.pickup_bol_documents(uuid,uuid,text)',1),
    ('rr_lease_private.pickup_mail_context(uuid,uuid,text,uuid[],text,text,uuid)',1),
    ('public.rr_driver_stop_mail_receipts(uuid)',3),
    ('public.rr_lease_driver_route(uuid)',2)
  ) expected(signature,document_reads) loop
    definition:=pg_get_functiondef(item.signature::regprocedure);
    matches:=(length(definition)-length(replace(definition,'from public.rr_lease_documents','')))/length('from public.rr_lease_documents')
      +(length(definition)-length(replace(definition,'join public.rr_lease_documents','')))/length('join public.rr_lease_documents');
    if matches<>item.document_reads then raise exception 'Unexpected pickup consumer: %',item.signature; end if;
    changed:=replace(replace(definition,'from public.rr_lease_documents','from rr_lease_private.pickup_effective_documents'),
      'join public.rr_lease_documents','join rr_lease_private.pickup_effective_documents');
    changed:=replace(changed,'from rr_lease_private.pickup_bol_filings','from rr_lease_private.pickup_effective_filings');
    if item.signature in ('public.rr_pickup_attachments(uuid,text)','rr_lease_private.pickup_bol_documents(uuid,uuid,text)') then
      if length(changed)-length(replace(changed,$src$status in ('assigned','picked_up','delivered')$src$,''))<>length($src$status in ('assigned','picked_up','delivered')$src$) then
        raise exception 'Unexpected pickup history read definition: %',item.signature;
      end if;
      changed:=replace(changed,$src$status in ('assigned','picked_up','delivered')$src$,$src$status in ('assigned','picked_up','delivered','closed')$src$);
    end if;
    execute changed;
  end loop;
end $migration$;

-- The original request's role remains authoritative for replay validation.
-- An older retry cannot undo a later classification or create another original.
-- The BOL-only legacy replay must read its physical original, because the
-- effective BOL list may now correctly exclude a reclassified cargo photo.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_pickup_bol_file(uuid,text,uuid,text,text,text,text)'::regprocedure);
  original text:=$src$select * into d from rr_lease_private.pickup_bol_documents(actor_id,l.id,p_stop_key) doc where doc.id=prior.document_id;$src$;
  replacement text:=$src$select doc.* into d from public.rr_lease_documents doc
      where doc.id=prior.document_id and doc.load_id=l.id and doc.kind='bol' and doc.is_ready
        and (doc.operator_visible or o.workspace_kind='carrier') and prior.stop_key=p_stop_key;$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected original BOL replay definition';
  end if;
  execute replace(definition,original,replacement);
end $migration$;
alter function public.rr_pickup_attachment_file(uuid,text,uuid,text,text,text,text,text) rename to pickup_attachment_file_original;
alter function public.pickup_attachment_file_original(uuid,text,uuid,text,text,text,text,text) set schema rr_lease_private;
alter function public.rr_pickup_bol_file(uuid,text,uuid,text,text,text,text) rename to pickup_bol_file_original;
alter function public.pickup_bol_file_original(uuid,text,uuid,text,text,text,text) set schema rr_lease_private;
revoke all on function rr_lease_private.pickup_attachment_file_original(uuid,text,uuid,text,text,text,text,text),
  rr_lease_private.pickup_bol_file_original(uuid,text,uuid,text,text,text,text) from public,anon,authenticated,service_role;
create function public.rr_pickup_attachment_file(p_load_id uuid,p_stop_key text,p_request_id uuid,p_file_name text,p_mime text,p_base64 text,p_sha256 text,p_kind text)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.pickup_classified_receipt(
    rr_lease_private.pickup_attachment_file_original(p_load_id,p_stop_key,p_request_id,p_file_name,p_mime,p_base64,p_sha256,p_kind),p_kind)
$$;
create function public.rr_pickup_bol_file(p_load_id uuid,p_stop_key text,p_request_id uuid,p_file_name text,p_mime text,p_base64 text,p_sha256 text)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.pickup_classified_receipt(
    rr_lease_private.pickup_bol_file_original(p_load_id,p_stop_key,p_request_id,p_file_name,p_mime,p_base64,p_sha256),'bol')
$$;

create function public.rr_pickup_attachment_reclassify(p_load_id uuid,p_stop_key text,p_document_id uuid,p_kind text,p_expected_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid(); l public.rr_lease_loads; o public.rr_lease_operators;
  d public.rr_lease_documents; prior rr_lease_private.pickup_bol_filings;
  current_kind text; changed timestamptz:=clock_timestamp();
begin
  if actor_id is null then raise insufficient_privilege using message='Sign in to your assigned load.'; end if;
  if p_kind is null or p_kind not in ('bol','cargo','seal') or p_expected_kind is null
    or p_expected_kind not in ('bol','cargo','seal') or p_document_id is null or nullif(btrim(p_stop_key),'') is null then
    raise invalid_parameter_value using message='Choose BOL, Cargo or Seal for this pickup file.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rr-pickup-bol:'||actor_id::text,0));
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    join auth.users u on u.id=actor_id and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered')
      and op.company_archived_at is null
      and (op.carrier_user_id=actor_id or (op.workspace_kind='leased' and op.driver_user_id=actor_id))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned pickup unavailable.'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  if not exists(select from rr_lease_private.route_stops(l) stop where stop->>'key'=p_stop_key and stop->>'kind'='pickup') then
    raise invalid_parameter_value using message='Pickup changed. Refresh the load.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||l.id||':'||p_stop_key,0));
  select * into d from public.rr_lease_documents where id=p_document_id and load_id=l.id
    and kind in ('bol','supporting') and is_ready and (operator_visible or o.carrier_user_id=actor_id) for share;
  if not found then raise insufficient_privilege using message='Pickup original unavailable.'; end if;
  select * into prior from rr_lease_private.pickup_bol_filings where document_id=d.id
    order by filed_at,request_id limit 1;
  if not found or prior.stop_key<>p_stop_key or
      exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id
        and (f.stop_key<>p_stop_key or f.attachment_kind<>prior.attachment_kind)) or
      d.kind<>(case when prior.attachment_kind='bol' then 'bol' else 'supporting' end) or
      exists(select from public.rr_lease_mail_events e where e.document_id=d.id and e.rejected_at is not null) then
    raise insufficient_privilege using message='Choose an original filed at this pickup.';
  end if;
  select coalesce(c.attachment_kind,prior.attachment_kind) into current_kind
    from (values(1)) singleton(n) left join rr_lease_private.pickup_attachment_classifications c on c.document_id=d.id;
  if current_kind=p_kind then return rr_lease_private.pickup_classified_receipt(to_jsonb(d),prior.attachment_kind); end if;
  if current_kind<>p_expected_kind then
    raise invalid_parameter_value using message='This file type changed. Refresh the pickup before editing it.';
  end if;
  if exists(select from rr_lease_private.pickup_mail_packets p where p.load_id=l.id and p.stop_key=p_stop_key
      and (p.status<>'retry' or p.sent_parts>0)) or
    exists(select from rr_lease_private.pickup_bol_mail m join public.rr_lease_documents sent on sent.id=m.document_id
      where sent.load_id=l.id and m.stop_key=p_stop_key and m.status<>'retry') or
    exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=l.id and g.stop_key=p_stop_key
      and g.manually_sent_at is not null) then
    raise invalid_parameter_value using message='Pickup email has already started. Check its receipt before changing file types.';
  end if;
  insert into rr_lease_private.pickup_attachment_classification_audit(document_id,load_id,stop_key,previous_kind,attachment_kind,actor,changed_at)
    values(d.id,l.id,p_stop_key,current_kind,p_kind,actor_id,changed);
  insert into rr_lease_private.pickup_attachment_classifications(document_id,load_id,stop_key,attachment_kind,actor,changed_at)
    values(d.id,l.id,p_stop_key,p_kind,actor_id,changed)
    on conflict(document_id) do update set attachment_kind=excluded.attachment_kind,actor=excluded.actor,changed_at=excluded.changed_at;
  return rr_lease_private.pickup_classified_receipt(to_jsonb(d),prior.attachment_kind);
end $$;

revoke all on function public.rr_pickup_attachment_file(uuid,text,uuid,text,text,text,text,text),
  public.rr_pickup_bol_file(uuid,text,uuid,text,text,text,text),
  public.rr_pickup_attachment_reclassify(uuid,text,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_pickup_attachment_file(uuid,text,uuid,text,text,text,text,text),
  public.rr_pickup_bol_file(uuid,text,uuid,text,text,text,text),
  public.rr_pickup_attachment_reclassify(uuid,text,uuid,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
