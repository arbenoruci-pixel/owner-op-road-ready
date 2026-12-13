-- One broker request for each carrier-paid delivery receipt. Original freight and settlement are unchanged.
begin;
create table rr_lease_private.lumper_rate_requests (
  id uuid primary key default gen_random_uuid(),
  load_id uuid not null,
  stop_key text not null,
  original_rate_id uuid references public.rr_lease_documents(id),
  recipient text,
  status text not null default 'pending' check(status in ('pending','sending','accepted','retry','review')),
  claim uuid,
  provider_id uuid,
  changed_at timestamptz not null default clock_timestamp(),
  unique(load_id,stop_key),
  foreign key(load_id,stop_key) references rr_lease_private.delivery_lumper_reports(load_id,stop_key)
);
create table rr_lease_private.lumper_rate_approvals (
  load_id uuid not null references public.rr_lease_loads(id),
  document_id uuid not null references public.rr_lease_documents(id),
  actor uuid not null,
  base_cents bigint not null,
  paid_cents bigint not null,
  total_cents bigint not null,
  manifest text not null,
  mode text not null check(mode in ('added','included')),
  approved_at timestamptz not null default clock_timestamp(),
  primary key(load_id,document_id,manifest),
  check(paid_cents>0 and base_cents>0 and
    ((mode='added' and total_cents=base_cents+paid_cents) or (mode='included' and total_cents=base_cents)))
);
alter table rr_lease_private.lumper_rate_requests enable row level security;
alter table rr_lease_private.lumper_rate_approvals enable row level security;
revoke all on rr_lease_private.lumper_rate_requests,rr_lease_private.lumper_rate_approvals from public,anon,authenticated;
create function rr_lease_private.queue_lumper_rate() returns trigger language plpgsql set search_path to '' as $$
begin
  if new.payer='carrier' then
    insert into rr_lease_private.lumper_rate_requests(load_id,stop_key,original_rate_id)
      values(new.load_id,new.stop_key,(select id from public.rr_lease_documents where load_id=new.load_id and kind='ratecon' and is_current))
      on conflict(load_id,stop_key) do nothing;
  end if;
  return new;
end;$$;
create trigger queue_lumper_rate after insert on rr_lease_private.delivery_lumper_reports for each row execute function rr_lease_private.queue_lumper_rate();
create function rr_lease_private.lumper_rate_snapshot(p_load_id uuid) returns jsonb language sql stable set search_path to '' as $$
  select jsonb_build_object('paid_cents',coalesce(sum(amount_cents),0),
    'manifest',encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(stop_key,document_id,amount_cents) order by stop_key),'[]'::jsonb)::text,'UTF8')),'hex'))
  from rr_lease_private.delivery_lumper_reports where load_id=p_load_id and payer='carrier'
$$;
create function rr_lease_private.lumper_current_approval(p_load_id uuid) returns jsonb language sql stable set search_path to '' as $$
  select jsonb_build_object('document_id',a.document_id,'sha256',d.sha256,'mode',a.mode,'total_cents',a.total_cents,
     'base_cents',a.base_cents,'paid_cents',a.paid_cents,'file_name',d.file_name,
     'scan_revision',coalesce((select max(s.revision) from rr_lease_private.company_scan_versions s where s.document_id=d.id
          and s.load_id=l.id and s.original_sha256=d.sha256 and s.carrier_user_id=o.carrier_user_id),0))
  from rr_lease_private.lumper_rate_approvals a join public.rr_lease_loads l on l.id=a.load_id
  join public.rr_lease_operators o on o.id=l.operator_id
  join public.rr_lease_documents d on d.id=a.document_id and d.load_id=l.id and d.is_ready and d.is_current
  where a.load_id=p_load_id and a.base_cents=l.gross_cents
    and a.manifest=rr_lease_private.lumper_rate_snapshot(l.id)->>'manifest'
  order by a.approved_at desc,a.document_id limit 1
$$;
create function public.rr_lumper_rate_status(p_load_id uuid) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare l public.rr_lease_loads; snap jsonb;
begin
  perform public.rr_driver_delivery_lumpers(p_load_id); -- same assignment/office access check
  select * into strict l from public.rr_lease_loads where id=p_load_id;
  snap:=rr_lease_private.lumper_rate_snapshot(l.id);
  return jsonb_build_object('load_id',l.id,'base_cents',l.gross_cents,'paid_cents',(snap->>'paid_cents')::bigint,
    'approval',rr_lease_private.lumper_current_approval(l.id),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('stop_key',q.stop_key,'amount_cents',r.amount_cents,'recipient',q.recipient,
      'status',case when q.status='sending' and q.changed_at<now()-interval '2 minutes' then 'review' else q.status end)
      order by q.stop_key) from rr_lease_private.lumper_rate_requests q join rr_lease_private.delivery_lumper_reports r using(load_id,stop_key)
      where q.load_id=l.id),'[]'::jsonb));
end;$$;
create function public.rr_lumper_rate_claim(p_actor uuid,p_load_id uuid,p_stop_key text) returns jsonb language plpgsql security definer set search_path to '' as $$
declare l public.rr_lease_loads; q rr_lease_private.lumper_rate_requests; r rr_lease_private.delivery_lumper_reports; d public.rr_lease_documents; v_recipient text; stop_no text;
begin
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators o on o.id=src.operator_id
    join rr_lease_private.pod_office_mail_transport t on t.singleton and t.carrier_user_id=o.carrier_user_id
    join auth.users u on u.id=o.carrier_user_id and lower(u.email)='nartaexpress@hotmail.com' and u.email_confirmed_at is not null
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered','closed')
      and src.cancelled_at is null and o.company_archived_at is null
      and (o.carrier_user_id=p_actor or (o.workspace_kind='leased' and o.driver_user_id=p_actor))
      and exists(select from auth.users a where a.id=p_actor and a.email_confirmed_at is not null and not coalesce((to_jsonb(a)->>'is_anonymous')::boolean,false))
      and src.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
      and coalesce(src.broker_rules->>'testOnly','false')<>'true'
      and not exists(select from rr_lease_private.ratecon_test_loads x where x.load_id=src.id)
    for share of src,o;
  if not found then return '{"status":"denied"}';end if;
  select * into q from rr_lease_private.lumper_rate_requests where load_id=l.id and stop_key=p_stop_key for update;
  if not found then return '{"status":"missing"}';end if;
  if q.status not in ('pending','retry') then
    return jsonb_build_object('status',case when q.status='sending' and q.changed_at<now()-interval '2 minutes' then 'review' else q.status end,'recipient',q.recipient);
  end if;
  if exists(select from public.rr_lease_documents x where x.load_id=l.id and x.kind='invoice' and x.is_current)
    or exists(select from public.rr_lease_factoring x where x.load_id=l.id) then return '{"status":"review"}';end if;
  v_recipient:=rr_lease_private.pickup_bol_recipient(l);
  if v_recipient is null then return '{"status":"needs_contact"}';end if;
  select * into strict r from rr_lease_private.delivery_lumper_reports where load_id=l.id and stop_key=p_stop_key and payer='carrier';
  select * into d from public.rr_lease_documents where id=r.document_id and load_id=l.id and kind='supporting' and is_ready and is_current and storage_backend='database';
  if not found then return '{"status":"review"}';end if;
  select s->>'number' into stop_no from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key and s->>'kind'='delivery';
  update rr_lease_private.lumper_rate_requests set status='sending',claim=gen_random_uuid(),recipient=v_recipient,changed_at=clock_timestamp()
    where id=q.id returning * into q;
  return jsonb_build_object('status','claimed','id',q.id,'claim',q.claim,'recipient',q.recipient,'load_id',l.id,'load_number',l.load_number,
    'delivery_number',coalesce(stop_no,''),'amount_cents',r.amount_cents,'document',jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,
      'size',d.byte_size,'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path,'bytes',
      (select replace(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),chr(10),'') from rr_lease_private.document_chunks c where c.document_id=d.id)));
end;$$;
-- Qualify the address variable in the update to avoid ambiguity with the column.
create function public.rr_lumper_rate_finish(p_id uuid,p_claim uuid,p_status text,p_provider_id uuid) returns boolean language plpgsql security definer set search_path to '' as $$
begin
  if p_status is null or p_status not in ('accepted','retry','review') or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
  update rr_lease_private.lumper_rate_requests set status=p_status,provider_id=p_provider_id,changed_at=clock_timestamp()
    where id=p_id and claim=p_claim and status='sending';
  return found;
end;$$;
create function public.rr_lumper_revised_rate_save(p_load_id uuid,p_total_cents bigint,p_included boolean,p_file_name text,p_sha256 text,p_base64 text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare actor_id uuid:=auth.uid(); l public.rr_lease_loads; d public.rr_lease_documents; raw bytea; n integer; doc_id uuid; snap jsonb; paid bigint; base bigint; mode text;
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
  snap:=rr_lease_private.lumper_rate_snapshot(l.id);paid:=(snap->>'paid_cents')::bigint;base:=l.gross_cents;
  if paid<=0 or base<=0 or p_included is null or p_total_cents is distinct from (case when p_included then base else base+paid end)
    then raise exception 'Revised broker total must cover the reported lumper exactly once.' using errcode='22023';end if;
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
  insert into rr_lease_private.lumper_rate_approvals(load_id,document_id,actor,base_cents,paid_cents,total_cents,manifest,mode)
    values(l.id,doc_id,actor_id,base,paid,p_total_cents,snap->>'manifest',mode)
    on conflict(load_id,document_id,manifest) do nothing;
  return public.rr_lumper_rate_status(l.id);
end;$$;
create function rr_lease_private.lumper_revised_doc(p_load_id uuid,p_doc_id uuid) returns boolean language sql stable set search_path to '' as $$
  select coalesce((rr_lease_private.lumper_current_approval(p_load_id)->>'document_id')=p_doc_id::text,false)
$$;
create function rr_lease_private.lumper_packet_ok(trip public.rr_lease_loads,packet jsonb) returns boolean language plpgsql stable set search_path to '' as $$
declare a jsonb; paid bigint; r record;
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
  return true;
end;$$;
-- Both direct send and Outlook draft use the same source validator. Preserve every existing check.
do $patch$ declare f text; prev text:=$old$elsif doc.kind not in ('supporting','expense') or not (src->>'id'=any(ids)) then return false; end if;$old$;
  next text:=$new$elsif doc.kind not in ('supporting','expense') or not (src->>'id'=any(ids) or rr_lease_private.lumper_revised_doc(trip.id,doc.id)) then return false; end if;$new$;
begin
  select pg_get_functiondef('rr_lease_private.packet_sources_ok(public.rr_lease_loads,uuid,jsonb,jsonb)'::regprocedure) into f;
  if strpos(f,prev)=0 or strpos(f,'return true;')=0 then raise exception 'Unexpected invoice source validator';end if;
  execute replace(replace(f,prev,next),'return true;','return rr_lease_private.lumper_packet_ok(trip,packet);');
end;$patch$;
revoke all on function public.rr_lumper_rate_status(uuid),public.rr_lumper_revised_rate_save(uuid,bigint,boolean,text,text,text),
  public.rr_lumper_rate_claim(uuid,uuid,text),public.rr_lumper_rate_finish(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_lumper_rate_status(uuid),public.rr_lumper_revised_rate_save(uuid,bigint,boolean,text,text,text) to authenticated;
grant execute on function public.rr_lumper_rate_claim(uuid,uuid,text),public.rr_lumper_rate_finish(uuid,uuid,text,uuid) to service_role;
revoke all on function rr_lease_private.queue_lumper_rate(),rr_lease_private.lumper_rate_snapshot(uuid),
  rr_lease_private.lumper_current_approval(uuid),rr_lease_private.lumper_revised_doc(uuid,uuid),rr_lease_private.lumper_packet_ok(public.rr_lease_loads,jsonb) from public,anon,authenticated;
commit;
