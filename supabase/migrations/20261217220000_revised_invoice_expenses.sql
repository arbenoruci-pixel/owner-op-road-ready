-- Bind other approved reimbursements to their originals while preserving freight and settlement.
begin;
set local lock_timeout='4s';
alter table rr_lease_private.lumper_rate_approvals add column other_receipts jsonb not null default '[]', add column other_cents bigint not null default 0;
alter table rr_lease_private.lumper_rate_approvals drop constraint lumper_rate_approvals_check;
alter table rr_lease_private.lumper_rate_approvals add constraint lumper_rate_approvals_check check(
 paid_cents>0 and base_cents>0 and other_cents>=0 and jsonb_typeof(other_receipts)='array' and
 total_cents=base_cents+other_cents+case when mode='added' then paid_cents else 0 end);

CREATE OR REPLACE FUNCTION public.rr_lumper_revised_rate_save(p_load_id uuid, p_total_cents bigint, p_included boolean, p_file_name text, p_sha256 text, p_base64 text, p_other_receipts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor_id uuid:=auth.uid(); l public.rr_lease_loads; d public.rr_lease_documents; raw bytea; n integer; doc_id uuid; snap jsonb; paid bigint; base bigint; mode text; receipt jsonb; extras jsonb:='[]'; extra bigint:=0;
begin
  if actor_id is null then raise insufficient_privilege;end if;
  perform rr_lease_private.step2c_lock_carrier(actor_id);
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators o on o.id=src.operator_id
    where src.id=p_load_id and o.carrier_user_id=actor_id and o.company_archived_at is null
      and src.status in ('assigned','picked_up','delivered','closed') and src.cancelled_at is null
      and src.load_type='FREIGHT' and src.billing_channel='FIRSTLINE_FACTORED' for update of src for share of o;
  if not found then raise insufficient_privilege using message='Carrier owner required.';end if;
  if exists(select from public.rr_lease_documents x where x.load_id=l.id and x.kind='invoice' and x.is_current)
    or exists(select from public.rr_lease_factoring x where x.load_id=l.id)
    or exists(select from rr_lease_private.company_packet_attempts x where x.load_id=l.id and x.status<>'retry')
    or exists(select from rr_lease_private.current_company_billing x where x.load_id=l.id and x.status<>'none')
    then raise exception 'An invoice is already recorded or pending.' using errcode='22023';end if;
  if jsonb_typeof(p_other_receipts) is distinct from 'array' or jsonb_array_length(p_other_receipts)>18 then
    raise exception 'Review each additional reimbursement receipt.' using errcode='22023';end if;
  for receipt in select value from jsonb_array_elements(p_other_receipts) loop
    if jsonb_typeof(receipt) is distinct from 'object' or coalesce(receipt->>'cents','')!~'^[1-9][0-9]{0,9}$'
      or coalesce(receipt->>'docId','')!~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      or exists(select from jsonb_array_elements(extras) x where x->>'docId'=receipt->>'docId') then
      raise exception 'Invalid or duplicate reimbursement receipt.' using errcode='22023';end if;
    select * into d from public.rr_lease_documents where id=(receipt->>'docId')::uuid and load_id=l.id
      and kind in ('supporting','expense') and is_current and is_ready and sha256=receipt->>'sha256' for share;
    if not found or not public.rr_lease_original_ready(d.id)
      or exists(select from rr_lease_private.delivery_lumper_reports x where x.document_id=d.id)
      or exists(select from rr_lease_private.lumper_rate_approvals x where x.document_id=d.id)
      or d.file_name ~* '^Revised-RateCon-' then
      raise exception 'Use a saved, current receipt distinct from the reported lumper and rate confirmation.' using errcode='22023';end if;
    extra:=extra+(receipt->>'cents')::bigint;
    extras:=extras||jsonb_build_array(jsonb_build_object('docId',d.id,'sha256',d.sha256,'cents',(receipt->>'cents')::bigint));
  end loop;
  snap:=rr_lease_private.lumper_rate_snapshot(l.id);paid:=(snap->>'paid_cents')::bigint;base:=l.gross_cents;
  if paid<=0 or base<=0 or p_included is null or (p_included and extra<>0) or p_total_cents is distinct from (case when p_included then base+extra else base+paid+extra end)
    then raise exception 'Revised broker total must cover the reported lumper and reviewed expenses exactly once.' using errcode='22023';end if;
  mode:=case when p_included then 'included' else 'added' end;
  if p_file_name is null or length(btrim(p_file_name)) not between 5 and 230 or p_file_name !~* '[.]pdf$'
    or p_file_name ~ '[[:cntrl:]/]' or strpos(p_file_name,chr(92))>0 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or p_base64 is null or length(p_base64) not between 4 and 16777216
    then raise exception 'Select the revised broker PDF up to 12 MB.' using errcode='22023';end if;
  raw:=decode(p_base64,'base64');n:=octet_length(raw);
  if n not between 10 and 12582912 or substring(raw from 1 for 5)<>'%PDF-'::bytea
    or substring(btrim(substring(raw from greatest(1,n-1023)),decode('00090a0c0d20','hex')) from greatest(1,octet_length(btrim(substring(raw from greatest(1,n-1023)),decode('00090a0c0d20','hex')))-4))<>'%%EOF'::bytea
    or encode(sha256(raw),'hex')<>p_sha256 then raise exception 'Incomplete revised PDF or checksum mismatch.' using errcode='22023';end if;
  perform pg_advisory_xact_lock(hashtextextended(actor_id::text||':'||p_sha256,0));
  if exists(select from public.rr_lease_documents x join public.rr_lease_loads t on t.id=x.load_id join public.rr_lease_operators o on o.id=t.operator_id
      where o.carrier_user_id=actor_id and x.sha256=p_sha256 and x.load_id<>l.id)
    then raise exception 'This PDF belongs to another load.' using errcode='23505';end if;
  select * into d from public.rr_lease_documents where load_id=l.id and sha256=p_sha256 order by is_current desc limit 1;
  if found then
    if not d.is_ready or not d.is_current or d.mime_type<>'application/pdf' or d.kind not in ('ratecon','supporting')
      or exists(select from rr_lease_private.delivery_lumper_reports x where x.document_id=d.id)
      or exists(select from rr_lease_private.lumper_rate_requests x where x.load_id=l.id and x.original_rate_id=d.id)
      or (d.kind='ratecon' and (not p_included or not exists(select from public.rr_lease_mail_events e where e.document_id=d.id and e.verified_for_billing and e.rejected_at is null and e.sha256=d.sha256)))
      then raise exception 'Choose the revised rate confirmation, not the original or receipt.' using errcode='22023';end if;
    doc_id:=d.id;
  else
    doc_id:=gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,is_current,operator_visible)
      values(doc_id,l.id,'supporting','Revised-RateCon-'||btrim(p_file_name),'application/pdf',n,p_sha256,'database',
        l.operator_id::text||'/'||l.id::text||'/'||doc_id::text,true,true,false) returning * into d;
    insert into rr_lease_private.document_chunks(document_id,chunk_index,bytes)
      select d.id,i,substring(raw from i*49152+1 for 49152) from generate_series(0,d.chunk_count-1) i;
  end if;
  insert into rr_lease_private.lumper_rate_approvals(load_id,document_id,actor,base_cents,paid_cents,total_cents,manifest,mode,other_receipts,other_cents)
    values(l.id,doc_id,actor_id,base,paid,p_total_cents,snap->>'manifest',mode,extras,extra)
    on conflict(load_id,document_id,manifest) do nothing;
  if not exists(select from rr_lease_private.lumper_rate_approvals a where a.load_id=l.id and a.document_id=doc_id
    and a.manifest=snap->>'manifest' and a.total_cents=p_total_cents and a.other_receipts=extras and a.mode=case when p_included then 'included' else 'added' end) then
    raise exception 'This revision already has a different approval; review the revised PDF.' using errcode='22023';end if;
  return public.rr_lumper_rate_status(l.id);
end;$function$;


-- Preserve the existing six-argument API for lumper-only callers.
create or replace function public.rr_lumper_revised_rate_save(p_load_id uuid,p_total_cents bigint,p_included boolean,p_file_name text,p_sha256 text,p_base64 text)
returns jsonb language sql security definer set search_path='' as $$
 select public.rr_lumper_revised_rate_save(p_load_id,p_total_cents,p_included,p_file_name,p_sha256,p_base64,'[]'::jsonb)
$$;
revoke all on function public.rr_lumper_revised_rate_save(uuid,bigint,boolean,text,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rr_lumper_revised_rate_save(uuid,bigint,boolean,text,text,text,jsonb) to authenticated;

CREATE OR REPLACE FUNCTION rr_lease_private.lumper_current_approval(p_load_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object('document_id',a.document_id,'sha256',d.sha256,'mode',a.mode,'total_cents',a.total_cents,
     'other_receipts',a.other_receipts,'other_cents',a.other_cents,'base_cents',a.base_cents,'paid_cents',a.paid_cents,'file_name',d.file_name,
     'scan_revision',coalesce((select max(s.revision) from rr_lease_private.company_scan_versions s where s.document_id=d.id
          and s.load_id=l.id and s.original_sha256=d.sha256 and s.carrier_user_id=o.carrier_user_id),0))
  from rr_lease_private.lumper_rate_approvals a join public.rr_lease_loads l on l.id=a.load_id
  join public.rr_lease_operators o on o.id=l.operator_id
  join public.rr_lease_documents d on d.id=a.document_id and d.load_id=l.id and d.is_ready and d.is_current
  where a.load_id=p_load_id and a.base_cents=l.gross_cents
    and a.manifest=rr_lease_private.lumper_rate_snapshot(l.id)->>'manifest'
    and not exists(select from jsonb_array_elements(a.other_receipts) x where not exists(
      select from public.rr_lease_documents receipt where receipt.id=(x->>'docId')::uuid and receipt.load_id=l.id
      and receipt.kind in ('supporting','expense') and receipt.is_ready and receipt.is_current and receipt.sha256=x->>'sha256'))
  order by a.approved_at desc,a.document_id limit 1
$function$;


CREATE OR REPLACE FUNCTION rr_lease_private.lumper_packet_ok(trip rr_lease_loads, packet jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare a jsonb; paid bigint; r record; extra jsonb;
begin
  paid:=(rr_lease_private.lumper_rate_snapshot(trip.id)->>'paid_cents')::bigint;
  if paid=0 then return true;end if;
  a:=rr_lease_private.lumper_current_approval(trip.id);
  if a is null or packet->>'freightCents' is distinct from trip.gross_cents::text or packet->>'totalCents' is distinct from a->>'total_cents'
    or not exists(select from jsonb_array_elements(packet->'sources') s where s->>'id'=a->>'document_id' and s->>'sha256'=a->>'sha256'
       and s->>'revision'=a->>'scan_revision') then return false;end if;
  for r in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id and payer='carrier' loop
    if not exists(select from jsonb_array_elements(packet->'receipts') x where x->>'docId'=r.document_id::text and x->>'cents'=r.amount_cents::text
       and x->>'payer'='carrier' and x->>'treatment'=case when a->>'mode'='added' then 'reimburse' else 'included' end) then return false;end if;
  end loop;
  for extra in select value from jsonb_array_elements(a->'other_receipts') loop
    if not exists(select from jsonb_array_elements(packet->'receipts') x where x->>'docId'=extra->>'docId'
      and x->>'cents'=extra->>'cents' and x->>'payer'='carrier' and x->>'treatment'='reimburse') then return false;end if;
  end loop;
  return true;
end;$function$;


do $patch$ declare f text; old text:=$old$or nullif(p_charges->>'revisedRateId','') is not null$old$;
begin
 select pg_get_functiondef('rr_lease_private.company_auto_invoice_evidence(uuid,jsonb,jsonb)'::regprocedure) into f;
 if strpos(f,old)=0 then raise exception 'Unexpected automatic invoice validator';end if;
 execute replace(f,old,$new$or (nullif(p_charges->>'revisedRateId','') is not null and
   p_charges->>'revisedRateId' is distinct from rr_lease_private.lumper_current_approval(trip.id)->>'document_id')$new$);
end;$patch$;
commit;
