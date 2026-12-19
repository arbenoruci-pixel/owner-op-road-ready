-- Only use the collision-checked Triple T order number returned by the
-- existing resolver. Do not derive new aliases in watch or document jobs.
-- Replacing existing signatures preserves all current execute grants.
CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_operational_queue(p_lease uuid, p_matches jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null then return null;end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches)>300 or octet_length(p_matches::text)>1000000 then raise exception 'Invalid review input';end if;
  insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at)
    select office,l.id,m->>'messageId',lower(m->>'sender'),(m->>'receivedAt')::timestamptz
    from jsonb_array_elements(p_matches) m join public.rr_lease_loads l on l.id::text=m->>'loadId'
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
      and l.load_number !~* '^TEST[-_]' and coalesce(length(m->>'messageId'),0) between 1 and 2048
      and coalesce(length(m->>'sender'),0) between 1 and 320
      and (m->'senderMatched'='true'::jsonb or (lower(m->>'sender')='noreply@truckertools.com' and m->>'subject'~*'load track'))
      and lower(m->>'sender') not in ('docs@nartaexpress.com','nartaexpress@hotmail.com')
      and nullif(m->>'receivedAt','') is not null
    on conflict do nothing;
  insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at)
    select office,m.load_id,m.message_id,m.sender,m.received_at
    from rr_dispatch_private.broker_watch_messages m join public.rr_lease_loads l on l.id=m.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where m.owner_id=office and m.received_at>clock_timestamp()-interval '48 hours'
      and (m.sender_matched or (m.sender='noreply@truckertools.com' and m.subject~*'load track'))
      and o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    on conflict do nothing;
  return (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
    select a.load_id as "loadId",a.message_id as "messageId",a.sender,l.load_number as "loadNumber",
      coalesce(nullif(l.broker_rules->>'brokerEmail',''),(select min(s->>'brokerEmail') from jsonb_array_elements(coalesce(l.steps,'[]')) s where lower(s->>'title')='broker contact'),'') as "brokerEmail",
      case when l.load_number ~ '^[0-9]{2}-[0-9]{6,12}$'
        then rr_dispatch_private.broker_auto_context(l.id)->>'mailAlias' end as "mailAlias"
    from rr_dispatch_private.broker_operational_review a join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where a.owner_id=office and a.analyzed_at is null and a.attempts<3 and a.next_attempt<=clock_timestamp()
      and o.company_archived_at is null and l.cancelled_at is null
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    order by a.received_at desc,a.message_id limit 8
  ) x);
end $function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_watch_claim(p_ticket text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); stamp timestamptz:=clock_timestamp();
  state_ rr_dispatch_private.broker_watch_state; lease_ uuid:=gen_random_uuid(); through_ timestamptz; loads_ jsonb;
begin
  if office is null or coalesce(p_ticket,'')!~'^[a-f0-9]{64}$' then return null;end if;
  select * into state_ from rr_dispatch_private.broker_watch_state where owner_id=office and ticket_expires>stamp
    and ticket_hash=extensions.digest(p_ticket,'sha256') and (lease_until is null or lease_until<=stamp) for update;
  if not found then return null;end if;
  through_:=least(stamp,state_.checked_through+interval '1 day');
  update rr_dispatch_private.broker_watch_state set ticket_hash=null,ticket_expires=null,lease_id=lease_,
    lease_until=stamp+interval '3 minutes',window_end=through_ where owner_id=office;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into loads_ from (
    select l.id,l.load_number as number,coalesce(nullif(l.broker_rules->>'brokerEmail',''),
      (select case when count(distinct s->>'brokerEmail')=1 then min(s->>'brokerEmail') end
       from jsonb_array_elements(coalesce(l.steps,'[]'::jsonb)) s where lower(s->>'title')='broker contact'),
      '') as "brokerEmail",
      case when l.load_number ~ '^[0-9]{2}-[0-9]{6,12}$'
        then rr_dispatch_private.broker_auto_context(l.id)->>'mailAlias' end as "mailAlias"
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where o.carrier_user_id=office and o.company_archived_at is null and l.load_type='FREIGHT'
      and l.cancelled_at is null and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days')) and l.load_number !~* '^TEST[-_]'
    order by (l.status in ('assigned','picked_up')) desc,l.updated_at desc limit 61
  ) x;
  return jsonb_build_object('lease',lease_,'from',state_.checked_through-interval '5 minutes','through',through_,'loads',loads_,
    'rateFrom',case when state_.rate_intake_started then state_.checked_through-interval '5 minutes'
      else least(state_.checked_through-interval '5 minutes',stamp-interval '1 day') end);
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
  and route_reason is null and source_conversation is not null
  and not exists(select from rr_dispatch_private.broker_mail_holds h
    where h.load_id=l.id and h.owner_id=office and h.handled_at is null)
  for share;
 rt:=r.settings->(case when p_kind='pod' then 'pod' else 'pickup_documents' end);
 if rt->>'mode' is distinct from 'thread' or
    rt#>>'{thread,conversationId}' is distinct from r.source_conversation or
    rt#>>'{thread,messageId}' is distinct from p_message_id or
    rt#>>'{thread,source}'='confirmed_arrival' or
    (rt#>>'{thread,receivedAt}')::timestamptz < (rr_dispatch_private.broker_auto_context(l.id)->>'notBefore')::timestamptz or
    -- A driver copied on operations cannot authorize a broker document resend.
    rr_dispatch_private.broker_email_scope(a.sender) is distinct from rr_dispatch_private.broker_email_scope(r.broker_email) or
    (rt#>>'{thread,source}'='active_exchange' and exists(
      select from jsonb_array_elements_text(rt#>'{thread,cc}') as t(addr)
      where rr_dispatch_private.broker_email_scope(t.addr) is distinct from rr_dispatch_private.broker_email_scope(r.broker_email)
        and t.addr is distinct from rr_dispatch_private.broker_auto_context(l.id)->>'driverEmail'
    )) or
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
       'recipient',recipient,'route',rt,
        'driverEmail',rr_dispatch_private.broker_auto_context(l.id)->>'driverEmail',
        'mailAlias',rr_dispatch_private.broker_auto_context(l.id)->>'mailAlias',
        'originalAt',original_time,'requestedAt',a.received_at,'files',files);
   end if;
 end if;
 update rr_dispatch_private.broker_document_followups set reason=hold_reason,changed_at=clock_timestamp() where id=j;
 return jsonb_build_object('id',j,'status','held','reason',hold_reason,'loadNumber',l.load_number,'kind',p_kind);
end $function$;
