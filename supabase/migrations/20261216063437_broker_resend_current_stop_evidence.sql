-- Only new, explicit requests qualify. Preserve prior attempts and original routing history.
set local lock_timeout='4s';
alter table rr_dispatch_private.broker_document_followups add column if not exists route_snapshot jsonb;
CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_mail_route_refresh_targets(p_lease uuid, p_changed_load_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); targets jsonb;
begin
  if office is null or not exists(select from rr_dispatch_private.broker_watch_state where owner_id=office and lease_id=p_lease and lease_until>clock_timestamp()) then return '[]';end if;
  -- An interrupted submission must never become a second automatic send.
  update rr_dispatch_private.broker_document_followups
     set status='unknown',reason='confirmation_timeout',changed_at=clock_timestamp()
   where owner_id=office and status='claimed' and changed_at<clock_timestamp()-interval '10 minutes';
  select coalesce(jsonb_agg(x.ctx),'[]') into targets from (
    select rr_dispatch_private.broker_auto_context(l.id) as ctx
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null
    left join rr_dispatch_private.broker_mail_routes r on r.load_id=l.id
    where l.load_type='FREIGHT' and l.cancelled_at is null and l.load_number !~* '^TEST[-_]'
      and (l.status in ('assigned','picked_up') or
        (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days' and
          (l.id=any(p_changed_load_ids) or
            ((r.load_id is null or (r.route_reason in ('incomplete_mailbox','mailbox_unavailable')
               and r.updated_at<clock_timestamp()-interval '2 hours')) and exists (
              select 1 from rr_dispatch_private.broker_operational_review v
              where v.owner_id=office and v.load_id=l.id and v.received_at>clock_timestamp()-interval '24 hours')))))
      and rr_lease_private.pickup_bol_recipient(l) is not null
      and (l.id=any(p_changed_load_ids) or r.load_id is null or r.updated_at<clock_timestamp()-interval '30 minutes'
        or r.broker_email is distinct from rr_lease_private.pickup_bol_recipient(l) or r.load_number<>l.load_number)
    order by (l.id=any(p_changed_load_ids)) desc nulls last, coalesce(r.updated_at,'-infinity'::timestamptz),l.id limit 4
  ) x;
  return targets;
end $function$;

CREATE OR REPLACE FUNCTION public.rr_broker_document_followup_claim(p_lease uuid, p_load_id uuid, p_message_id text, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); a rr_dispatch_private.broker_operational_review%rowtype;
 l public.rr_lease_loads%rowtype; r rr_dispatch_private.broker_mail_routes%rowtype;
 j uuid; ids uuid[]; packet rr_lease_private.pickup_mail_packets%rowtype; stamp timestamptz; original_time timestamptz; recipient text; rt jsonb; original_job uuid;
 files jsonb; hold_reason text:='unverified_document'; n int; total bigint;
begin
 if office is null or p_kind not in ('bol','pod') then return null; end if;
 select * into a from rr_dispatch_private.broker_operational_review where owner_id=office and load_id=p_load_id and message_id=p_message_id
 and error_code is null and analyzed_at is not null and received_at<=clock_timestamp() and received_at>clock_timestamp()-interval '24 hours'
 and received_at >= (select enabled_at from rr_dispatch_private.broker_document_followup_scope where owner_id=office and enabled);
 if not found then return null;end if;
 select x.* into l from public.rr_lease_loads x join public.rr_lease_operators o on o.id=x.operator_id 
 where x.id=p_load_id and o.carrier_user_id=office and o.company_archived_at is null and x.cancelled_at is null and x.load_type='FREIGHT' and x.load_number !~* '^TEST[-_]'
   and not exists(select 1 from rr_lease_private.ratecon_test_loads q where q.load_id=x.id) for share of x,o;
 if not found then return null;end if;
 select greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at)
   into stamp from public.rr_lease_operators o where o.id=l.operator_id;
 insert into rr_dispatch_private.broker_document_followups(owner_id,load_id,message_id,kind,status,reason)
 values(office,l.id,p_message_id,p_kind,'held','verification_pending') on conflict do nothing returning id into j;
 if j is null then return null;end if;
 select * into r from rr_dispatch_private.broker_mail_routes where load_id=l.id and owner_id=office and load_number=l.load_number
  and broker_email=rr_lease_private.pickup_bol_recipient(l)
  and updated_at>=clock_timestamp()-interval '30 minutes'
  and source_conversation is not null for share;
 rt:=r.settings->(case when p_kind='pod' then 'pod' else 'pickup_documents' end);
 if rt->>'mode' is distinct from 'thread' or
    rt#>>'{thread,conversationId}' is distinct from r.source_conversation or
    (rt#>>'{thread,receivedAt}')::timestamptz < (rr_dispatch_private.broker_auto_context(l.id)->>'notBefore')::timestamptz or
    a.sender is null or not (
 a.sender=r.broker_email or coalesce(rt->'thread'->'to','[]') ? a.sender or coalesce(rt->'thread'->'cc','[]') ? a.sender
 ) then hold_reason:='unverified_team';
 elsif p_kind='pod' then
   select count(*) into n from rr_lease_private.arrival_pod_mail where load_id=l.id and purpose='delivery_review' and status='accepted';
   if n=1 and l.status='delivered' and l.final_pod_id is not null then
    select id,document_ids,changed_at,lower(arrival_pod_mail.recipient) into original_job,ids,original_time,recipient
    from rr_lease_private.arrival_pod_mail where load_id=l.id and purpose='delivery_review' and status='accepted'
     and returned_at is null and broker_received_at is null
     and exists(select 1 from rr_lease_private.driver_stop_pods linked
           join rr_lease_private.route_stops(l) s on s->>'kind'='delivery' and s->>'key'=linked.stop_key
           where linked.load_id=l.id and linked.document_id=l.final_pod_id
           and linked.stop_key=arrival_pod_mail.stop_key)
     and (select count(*) from rr_lease_private.route_stops(l) s where s->>'kind'='delivery')=1;
    if ids is distinct from array[l.final_pod_id] or
       (select count(*) from public.rr_lease_documents d where d.load_id=l.id and d.kind='pod' and d.is_current and d.is_ready)<>1 then ids:=null; end if;
   end if;
 else
   -- A filed immutable BOL uses effective pickup filings, not the rate/POD current bit.
   -- Select only originals actually sent, in packet order. Photos and seals stay out.
   select count(*) into n from rr_lease_private.pickup_mail_packets where load_id=l.id and status='accepted';
   if n=1 and l.status in ('assigned','picked_up','delivered')
       and (select count(*) from rr_lease_private.route_stops(l) st where st->>'kind'='pickup')=1 then
     select * into packet from rr_lease_private.pickup_mail_packets
       where load_id=l.id and status='accepted' and source='app'
         and sent_parts=cardinality(part_ends) and sent_parts>0 for share;
     if found and exists(select from rr_lease_private.route_stops(l) st
          where st->>'kind'='pickup' and st->>'key'=packet.stop_key)
        and exists(select from rr_lease_private.driver_stop_completions c
          where c.load_id=l.id and c.stop_key=packet.stop_key and c.done_at<=a.received_at) then
       original_job:=packet.id; original_time:=packet.changed_at; recipient:=lower(packet.recipient);
       select array_agg(d.id order by pos) into ids
         from unnest(packet.document_ids) with ordinality as page(doc_id,pos)
         join public.rr_lease_documents d on d.id=page.doc_id and d.load_id=l.id and d.kind='bol'
        where exists(select 1 from rr_lease_private.pickup_effective_filings f
          where f.document_id=d.id and f.stop_key=packet.stop_key and f.attachment_kind='bol'
            and f.filed_at<=original_time and (stamp is null or f.filed_at>=stamp))
        and exists(select 1 from rr_lease_private.pickup_bol_filings f
          where f.document_id=d.id and f.stop_key=packet.stop_key and f.attachment_kind='bol')
        and not exists(select 1 from rr_lease_private.pickup_effective_filings f
          where f.document_id=d.id and (f.stop_key is distinct from packet.stop_key or f.attachment_kind is distinct from 'bol'));
       -- Hold the entire request on any correction, added page or uncertain reclassification.
       if exists(select 1 from public.rr_lease_documents d where d.load_id=l.id and
          (d.kind='bol' and (d.is_ready or d.id=any(packet.document_ids)) or exists(
            select 1 from rr_lease_private.pickup_effective_filings f
             where f.document_id=d.id and f.attachment_kind='bol'))
          and not (d.id=any(coalesce(ids,'{}'::uuid[])))) then
         ids:=null;hold_reason:='pickup_documents_changed';
       end if;
     end if;
   end if;
 end if;
 if ids is not null and cardinality(ids) between 1 and 12 and original_time<a.received_at
    and (stamp is null or original_time>=stamp) and recipient=r.broker_email then
   select count(distinct d.sha256),sum(d.byte_size) into n,total
    from public.rr_lease_documents d where d.id=any(ids) and d.load_id=l.id and d.kind=p_kind
     and d.is_ready and d.storage_backend='database' and d.created_at<=original_time
     and d.byte_size between 1 and 5000000 and d.sha256 ~ '^[a-f0-9]{64}$'
     and ((p_kind='pod' and d.is_current and d.mime_type='application/pdf')
       or (p_kind='bol' and d.mime_type in ('application/pdf','image/jpeg','image/png')))
     and (select count(*) from rr_lease_private.document_chunks c where c.document_id=d.id)=d.chunk_count
     and not exists(select from public.rr_lease_mail_events m where m.document_id=d.id and m.rejected_at is not null)
     and not exists(select from rr_lease_private.company_scan_versions cv where cv.document_id=d.id);
   if n=cardinality(ids) and total<=5000000 then
     begin
       update rr_dispatch_private.broker_document_followups set status='claimed',reason=null,
         document_ids=ids,original_at=original_time,original_recipient=recipient,route_snapshot=rt,
         changed_at=clock_timestamp() where id=j;
     exception when unique_violation then
       update rr_dispatch_private.broker_document_followups set reason='already_attempted' where id=j;
       return jsonb_build_object('id',j,'status','held','reason','already_attempted','loadNumber',l.load_number,'kind',p_kind);
     end;
     select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,
       'sha256',d.sha256,'bytes',replace(encode((select string_agg(c.bytes,''::bytea order by c.chunk_index)
          from rr_lease_private.document_chunks c where c.document_id=d.id),'base64'), E'\n','')) order by page.pos)
       into files from unnest(ids) with ordinality as page(doc_id,pos)
       join public.rr_lease_documents d on d.id=page.doc_id and d.load_id=l.id;
     return jsonb_build_object('id',j,'status','claimed','loadNumber',l.load_number,'kind',p_kind,
       'recipient',recipient,'route',rt,'originalAt',original_time,'requestedAt',a.received_at,'files',files);
   end if;
 end if;
 update rr_dispatch_private.broker_document_followups set reason=hold_reason,changed_at=clock_timestamp() where id=j;
 return jsonb_build_object('id',j,'status','held','reason',hold_reason,'loadNumber',l.load_number,'kind',p_kind);
end $function$;
revoke all on function public.rr_broker_document_followup_claim(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.rr_broker_document_followup_claim(uuid,uuid,text,text) to service_role;
