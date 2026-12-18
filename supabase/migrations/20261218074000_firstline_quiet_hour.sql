-- Automatic FirstLine submission only for Narta freight completed after opt-in.
-- The final stop must actually be complete. The timer never completes a stop.
create or replace function rr_lease_private.invoice_finished(k uuid)
returns boolean language sql stable set search_path='' as $$
select exists(
 select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 join rr_lease_private.company_auto_invoice_settings t on t.owner_id=o.carrier_user_id and t.enabled
 where l.id=k and o.company_archived_at is null and o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404'
 and l.load_type='FREIGHT' and l.billing_channel='FIRSTLINE_FACTORED'
 and l.status in ('assigned','picked_up','delivered','closed') and l.cancelled_at is null
 and l.load_number !~* '^(TEST|QA|DEMO|RR-POD-(LIVE-)?(QA|TEST))[-_]' and lower(coalesce(l.broker_rules->>'testOnly','false'))<>'true'
 and not exists(select from rr_lease_private.ratecon_test_loads r where r.load_id=k)
 and exists(select from rr_lease_private.driver_stop_completions c where c.load_id=k and c.done_at>=t.enabled_at
 and c.stop_key=(select x->>'key' from rr_lease_private.route_stops(l) with ordinality r(x,n) where x->>'kind'='delivery' order by n desc limit 1))
 and not exists(select from rr_lease_private.route_stops(l) st
 left join rr_lease_private.driver_stop_completions c on c.load_id=k and c.stop_key=st->>'key'
 where c.done_at is null or c.done_at>clock_timestamp() or c.done_at<greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at)
 or (coalesce((rr_lease_private.terminal_stop_rules(l,st)->>'awaitBrokerOk')::boolean,false)
 and not exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=k and g.stop_key=st->>'key' and g.broker_ok_at is not null)))
 and not exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=k and not exists(
 select from rr_lease_private.driver_stop_completions c where c.load_id=k and c.stop_key=g.stop_key and c.done_at is not null))
)
$$;
create or replace function rr_lease_private.reset_invoice_clock(k uuid)
returns void language plpgsql security definer set search_path='' as $$
declare l public.rr_lease_loads; w rr_lease_private.final_pod_queue; stamp timestamptz; doc uuid; why text;
begin
 if k is null then return;end if;
 select a.* into l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
 join rr_lease_private.company_auto_invoice_settings t on t.owner_id=o.carrier_user_id and t.enabled
 where a.id=k and o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404' for no key update of a;
 if not found then return;end if;
 select * into w from rr_lease_private.final_pod_queue where load_id=k for update;
 if w.decision_tx=txid_current() or w.state in ('processing','submitted','review') or
 exists(select from rr_lease_private.company_auto_invoice_jobs j where j.load_id=k and (j.packet_claim_id is not null or j.status in ('sending','submitted','review','held'))) then return;end if;
 stamp:=clock_timestamp();
 if exists(select from rr_lease_private.company_billing_events where load_id=k)
 or exists(select from rr_lease_private.company_packet_attempts where load_id=k)
 or exists(select from public.rr_lease_factoring where load_id=k)
 or exists(select from public.rr_lease_documents where load_id=k and kind='invoice')
 or exists(select from rr_lease_private.invoice_requests where load_id=k)
 or exists(select from rr_lease_private.company_invoice_drafts where load_id=k) then why:='existing_billing';
 elsif not rr_lease_private.invoice_finished(k) then why:='awaiting_finish';
 else
 select d.id into doc from rr_lease_private.driver_stop_pods p join public.rr_lease_documents d on d.id=p.document_id and d.load_id=p.load_id
 where p.load_id=k and d.is_current and d.is_ready and d.kind='pod' and d.mime_type='application/pdf'
 and p.stop_key=(select x->>'key' from rr_lease_private.route_stops(l) with ordinality as r(x,n) where x->>'kind'='delivery' order by n desc limit 1)
 order by p.attached_at desc,d.id limit 1;
 doc:=coalesce(l.final_pod_id,doc);
 if doc is null or not exists(select from public.rr_lease_documents d where d.id=doc and d.load_id=k and d.is_current and d.is_ready and d.kind='pod' and d.mime_type='application/pdf') then why:='awaiting_pod';
 elsif rr_lease_private.product_return_open(k) then why:='product_return_open';end if;
 end if;
 if why is not null and doc is null then
   update rr_lease_private.final_pod_queue set state='held',reason=why,updated_at=stamp,submitted=stamp,due=stamp+interval '1 hour'
   where load_id=k and state in ('waiting','queued','draft_ready');
   return;
 end if;
 insert into rr_lease_private.final_pod_queue(load_id,document_id,submitted,due,updated_at,state,reason)
 values(k,doc,stamp,stamp+interval '1 hour',stamp,case when why is null then 'waiting' else 'held' end,why)
 on conflict(load_id) do update set document_id=excluded.document_id,submitted=stamp,due=stamp+interval '1 hour',updated_at=stamp,
 reason=why,decision_tx=null,state=case when why is not null then 'held'
 when exists(select from rr_lease_private.company_auto_invoice_jobs j where j.load_id=k and j.status in ('pending','preparing','ready')) then 'queued' else 'waiting' end;
end $$;
create or replace function rr_lease_private.watch_final_pod()
returns trigger language plpgsql security definer set search_path='' as $$
declare k uuid;
begin
 if tg_op='UPDATE' and (to_jsonb(new)-'updated_at')=(to_jsonb(old)-'updated_at') then return null;end if;
 if tg_table_name='rr_lease_loads' then k:=new.id;
 else k:=case when tg_op='DELETE' then old.load_id else new.load_id end;
 end if;
 perform rr_lease_private.reset_invoice_clock(k);
 if tg_op='UPDATE' and tg_table_name<>'rr_lease_loads' and (to_jsonb(old)->>'load_id')::uuid is distinct from k then
 perform rr_lease_private.reset_invoice_clock((to_jsonb(old)->>'load_id')::uuid);end if;
 return null;
end $$;
create or replace function rr_lease_private.invoice_due(k uuid)
returns boolean language sql stable set search_path='' as $$
 select exists(select from rr_lease_private.final_pod_queue w join public.rr_lease_loads l on l.id=w.load_id
 join public.rr_lease_documents d on d.id=w.document_id and d.load_id=l.id
 where w.load_id=k and w.state='queued' and w.due<=now() and w.submitted+interval '1 hour'<=now()
 and l.status in ('delivered','closed') and l.final_pod_id=w.document_id and l.actual_delivery_date is not null
 and d.is_ready and d.is_current and d.kind='pod' and d.mime_type='application/pdf'
 and rr_lease_private.invoice_finished(k) and not rr_lease_private.product_return_open(k))
$$;
-- A reviewed job can supersede an unclaimed automatic one. Preserve the latest edit deadline.
create or replace function rr_lease_private.sync_invoice_review_clock()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status<>'pending' or new.packet_claim_id is not null or exists(select from rr_lease_private.final_pod_queue where load_id=new.load_id and decision_tx=txid_current()) then return null;end if;
 perform rr_lease_private.reset_invoice_clock(new.load_id);
 update rr_lease_private.final_pod_queue set state='queued',review_id=new.review_id,reason=null
 where load_id=new.load_id and state in ('waiting','queued');return null;
end $$;
-- Expose only the assigned operator's timer. This endpoint cannot initiate a submission.
create or replace function public.rr_load_invoice_clock(p_load_id uuid,p_adding boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare w rr_lease_private.final_pod_queue; l public.rr_lease_loads; en boolean; since_ timestamptz;
begin
 select a.* into l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
 where a.id=p_load_id and o.company_archived_at is null and o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404'
 and a.load_type='FREIGHT' and a.billing_channel='FIRSTLINE_FACTORED' and a.cancelled_at is null
 and auth.uid()=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end;
 if not found then return jsonb_build_object('state','unavailable');end if;
 if exists(select from rr_lease_private.company_billing_events where load_id=l.id and status in ('invoiced','paid','received'))
 or exists(select from rr_lease_private.company_packet_attempts where load_id=l.id and status='accepted')
 or exists(select from public.rr_lease_factoring where load_id=l.id and sent_at is not null) then return jsonb_build_object('state','invoiced');end if;
 if rr_lease_private.product_return_open(l.id) then return jsonb_build_object('state','return');end if;
 select enabled,enabled_at into en,since_ from rr_lease_private.company_auto_invoice_settings where owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404';
 if en is not true then return jsonb_build_object('state','off');end if;
 if p_adding and exists(select from rr_lease_private.final_pod_queue where load_id=l.id and state in ('waiting','queued') and submitted>=since_) then
   perform rr_lease_private.reset_invoice_clock(l.id);
 end if;
 select * into w from rr_lease_private.final_pod_queue where load_id=l.id and submitted>=since_;
 if not found then return jsonb_build_object('state','unavailable');end if;
 if exists(select from rr_lease_private.company_auto_invoice_jobs j where j.load_id=l.id and j.status in ('sending','submitted','review')) then return jsonb_build_object('state','processing');end if;
 return jsonb_build_object('state',w.state,'due',w.due);
end $$;
CREATE OR REPLACE FUNCTION rr_lease_private.process_final_pod(k uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
 act constant text:='Automatic approval under Narta final POD policy';
 w rr_lease_private.final_pod_queue; l public.rr_lease_loads; st jsonb; n int:=0; doc uuid; rc uuid;
 dt date; last_key text; cnt int; src jsonb; fees jsonb; ev jsonb; rid uuid; why text; paid text:='none'; receipts jsonb:='[]'; lr rr_lease_private.delivery_lumper_reports;
begin
 perform rr_lease_private.step2c_lock_carrier(owner_);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=owner_ for update;
 if not found then raise exception 'Missing Narta company';end if;
 select * into l from public.rr_lease_loads where id=k for update;
 if rr_lease_private.product_return_open(k) then return 'skip';end if;
 select * into w from rr_lease_private.final_pod_queue where load_id=k and state='waiting' and due<=now() and submitted+interval '1 hour'<=now() for update;
 if not found then return 'skip';end if;
 begin
 if not rr_lease_private.invoice_finished(k) or l.cancelled_at is not null
 or (l.status in ('assigned','picked_up') and (l.final_pod_id is not null or l.actual_delivery_date is not null))
 or (l.status in ('delivered','closed') and (l.final_pod_id is distinct from w.document_id or l.actual_delivery_date is null))
 or l.billing_channel<>'FIRSTLINE_FACTORED' or l.load_type<>'FREIGHT' or coalesce(l.gross_cents,0)<=0
 or l.load_number ~* '^(TEST-|QA-|RR-POD-)' or lower(coalesce(l.broker_rules->>'testOnly','false'))='true'
 or not exists(select from public.rr_lease_operators o join rr_lease_private.company_auto_invoice_settings s on s.owner_id=o.carrier_user_id
 where o.id=l.operator_id and o.carrier_user_id=owner_ and o.company_archived_at is null and s.enabled and s.enabled_at<=w.submitted)
 or exists(select from rr_lease_private.company_billing_events where load_id=k)
 or exists(select from rr_lease_private.company_packet_attempts where load_id=k)
 or exists(select from rr_lease_private.company_invoice_drafts where load_id=k)
 or exists(select from rr_lease_private.invoice_requests where load_id=k)
 or exists(select from rr_lease_private.company_auto_invoice_jobs where load_id=k)
 or (l.status in ('assigned','picked_up') and exists(select from rr_lease_private.pod_delivery_links where load_id=k))
 or exists(select from public.rr_lease_factoring where load_id=k)
 or exists(select from public.rr_lease_documents where load_id=k and kind='invoice')
 or exists(select from public.rr_lease_loads other join public.rr_lease_operators op on op.id=other.operator_id where other.id<>k and other.load_number=l.load_number and op.carrier_user_id=owner_ and other.cancelled_at is null)
 then raise exception 'Office review or existing billing';end if;
 if l.status in ('assigned','picked_up') then perform rr_lease_private.step2a_assert_pod_review_open(k);end if;
 update rr_lease_private.final_pod_queue set state='processing',decision_tx=txid_current() where load_id=k;
 select count(*) into cnt from rr_lease_private.route_stops(l) x where x->>'kind'='delivery';
 if l.status in ('delivered','closed') then
 if cnt=0 or exists(select from generate_series(1,cnt) i where not exists(
 select from (select document_id from rr_lease_private.pod_delivery_links where load_id=k and delivery=i order by revision desc limit 1) p
 join public.rr_lease_documents d on d.id=p.document_id and d.load_id=k and d.kind='pod' and d.is_ready and d.is_current and d.mime_type='application/pdf'
 join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=k and m.sha256=d.sha256 and m.verified_for_billing and m.rejected_at is null
 where (i<cnt or d.id=w.document_id) and public.rr_lease_original_ready(d.id)))
 or exists(select from rr_lease_private.arrival_pod_mail where load_id=k and purpose='delivery_review' and status<>'accepted')
 then raise exception 'Review signed delivery coverage';end if;
 else
 if cnt=0 or cnt<>(select count(*) from public.rr_lease_documents where load_id=k and kind='pod' and is_current and mime_type='application/pdf')
 or exists(select from rr_lease_private.pod_mail_outbox where load_id=k and (addendum or not assigned_upload))
 then raise exception 'Review POD count or correction';end if;
 for st in select x from rr_lease_private.route_stops(l) with ordinality r(x,i) order by i loop
 last_key:=st->>'key';

 if not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=k and c.stop_key=last_key and c.done_at<=clock_timestamp()) then raise exception 'Incomplete stop';end if;
 if st->>'kind'<>'delivery' then continue;end if;
 n:=n+1;
 select d.id into strict doc from rr_lease_private.driver_stop_pods p join public.rr_lease_documents d on d.id=p.document_id and d.load_id=p.load_id
 join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=k and m.sha256=d.sha256
 join rr_lease_private.pod_mail_outbox q on q.document_id=d.id and q.load_id=k
 where p.load_id=k and p.stop_key=last_key and d.is_current and d.is_ready and d.kind='pod' and d.mime_type='application/pdf'
 and m.source_kind='driver_upload' and m.carrier_user_id=owner_ and m.rejected_at is null and not m.verified_for_billing
 and q.assigned_upload and not q.addendum and q.status='accepted' and public.rr_lease_original_ready(d.id);
 if n=cnt and doc<>w.document_id then raise exception 'Final POD mismatch';end if;
 if exists(select from rr_lease_private.arrival_pod_mail where load_id=k and stop_key=last_key and purpose='delivery_review' and status<>'accepted') then raise exception 'Broker delivery problem';end if;
 insert into rr_lease_private.step2b_pod_decisions(document_id,carrier_user_id,decision,set_as_final,reason,decided_by)
 values(doc,owner_,'APPROVE',n=cnt,act,null);
 update public.rr_lease_mail_events set verified_for_billing=true,approved_by=owner_,approved_at=clock_timestamp(),approval_reason=act where document_id=doc and load_id=k;
 insert into rr_lease_private.pod_delivery_links(load_id,delivery,revision,document_id,decided_by) values(k,n,1,doc,owner_);
 end loop;

 select (c.done_at at time zone coalesce(x->>'zone','America/Chicago'))::date into strict dt from rr_lease_private.route_stops(l) x
 join rr_lease_private.driver_stop_completions c on c.load_id=k and c.stop_key=x->>'key'
 where x->>'kind'='delivery' and x->>'key'=last_key;
 update rr_lease_private.pod_invoice_drafts set delivery_total=cnt,updated_at=clock_timestamp() where load_id=k;
 if not found then raise exception 'Missing POD draft';end if;
 perform public.rr_lease_finalize_delivery(k,w.document_id,dt,true);
 end if;
 exception when others then
 update rr_lease_private.final_pod_queue set state='held',reason=left('Delivery: '||sqlerrm,250),updated_at=clock_timestamp() where load_id=k;
 return 'held: '||sqlerrm;end;
 begin
 select d.id into strict rc from public.rr_lease_documents d join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=d.load_id
 where d.load_id=k and d.is_current and d.kind='ratecon' and d.is_ready and m.sha256=d.sha256 and m.carrier_user_id=owner_
 and (m.verified_for_billing or m.source_kind='owner_upload') and m.rejected_at is null and public.rr_lease_original_ready(d.id);
 if (select count(*) from rr_lease_private.delivery_lumper_reports where load_id=k)<>cnt then raise exception 'Missing lumper decision';end if;
 for lr in select * from rr_lease_private.delivery_lumper_reports where load_id=k and payer<>'none' order by stop_key loop
 if lr.payer='broker' and lr.document_id is null and lr.amount_cents=0 then paid:='broker';continue;end if;
 if lr.payer<>'broker' or lr.document_id is null or lr.amount_cents<=0 then raise exception 'Verify lumper reimbursement and revised rate';end if;
 paid:='broker';receipts:=receipts||jsonb_build_array(jsonb_build_object('cents',lr.amount_cents,'docId',lr.document_id,'payer','broker','treatment','records','reference',''));
 end loop;
 update public.rr_lease_mail_events set verified_for_billing=true where document_id=rc and load_id=k and not verified_for_billing;
 select jsonb_agg(jsonb_build_object('id',d.id,'sha256',d.sha256,'revision',coalesce((select max(v.revision) from rr_lease_private.company_scan_versions v where v.load_id=k and v.document_id=d.id and v.original_sha256=d.sha256),0)) order by case when d.id=rc then 0 else coalesce(p.delivery,999) end,d.id) into src
 from public.rr_lease_documents d left join lateral
 (select min(z.delivery) delivery from (select distinct on (delivery) delivery,document_id from rr_lease_private.pod_delivery_links where load_id=k order by delivery,revision desc) z where z.document_id=d.id) p on true
 where d.load_id=k and (d.id=rc or p.delivery is not null or d.id in(select document_id from rr_lease_private.delivery_lumper_reports where load_id=k));
 fees:=jsonb_build_object('freightCents',l.gross_cents,'lumperDecision',paid,'receipts',receipts,'lumperIncluded',false,'revisedRateId',null);
 ev:=rr_lease_private.company_auto_invoice_evidence(k,src,fees);
 if ev->'blocking_reasons' is distinct from '[]'::jsonb then raise exception 'Invoice check: %',ev->'blocking_reasons';end if;
 insert into rr_lease_private.company_auto_invoice_reviews(load_id,actor,sources,charges,evidence_hash)
 values(k,owner_,src,fees,ev->>'evidence_hash') returning id into rid;
 insert into rr_lease_private.company_auto_invoice_jobs(load_id,owner_id,review_id,sources,charges,evidence_hash)
 values(k,owner_,rid,src,fees,ev->>'evidence_hash');
 update rr_lease_private.final_pod_queue set state='queued',review_id=rid,updated_at=clock_timestamp() where load_id=k;
 return 'queued';
 exception when others then
 update rr_lease_private.final_pod_queue set state='held',reason=left('Billing: '||sqlerrm,250),updated_at=clock_timestamp() where load_id=k;
 return 'delivered; held: '||sqlerrm;end;
end $function$;
CREATE OR REPLACE FUNCTION rr_lease_private.company_auto_invoice_evidence(p_load_id uuid, p_sources jsonb, p_charges jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
 owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
 trip public.rr_lease_loads; draft jsonb; billing rr_lease_private.company_billing_events;
 docs jsonb:='[]'; files jsonb:='[]'; src jsonb; rec jsonb; report record;
 doc public.rr_lease_documents; scan rr_lease_private.company_scan_versions;
 packet jsonb; total_ bigint; extra_ bigint:=0; bytes_ bigint:=0; reports jsonb; snapshot jsonb;
begin
 select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null;
 if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('owner_required'));end if;
 if not exists(select from rr_lease_private.company_auto_invoice_settings s
   join rr_lease_private.company_auto_invoice_deliveries d on d.owner_id=s.owner_id and d.enabled_at=s.enabled_at
   where s.owner_id=owner_ and s.enabled and d.load_id=trip.id and d.delivered_at>=s.enabled_at
   and exists(select from rr_lease_private.driver_stop_completions c where c.load_id=trip.id
     and c.stop_key=(select r->>'key' from rr_lease_private.route_stops(trip) r where r->>'kind'='delivery'
        order by (r->>'number')::int desc limit 1) and c.done_at between s.enabled_at and clock_timestamp())) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('future_delivery_required'));end if;
 if trip.status not in ('delivered','closed') or trip.final_pod_id is null or not rr_lease_private.invoice_finished(trip.id) or rr_lease_private.product_return_open(trip.id) then
 return jsonb_build_object('blocking_reasons',jsonb_build_array('load_not_closed'));
 end if;
 if trip.cancelled_at is not null or trip.actual_delivery_date is null
   or trip.actual_delivery_date>(now() at time zone 'America/Chicago')::date
   or trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
   or coalesce(trip.gross_cents,0)<=0 or coalesce(trip.load_number,'')!~'^[A-Za-z0-9._-]{1,60}$'
   or trip.load_number ~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
   or lower(coalesce(trip.broker_rules->>'testOnly','false'))='true'
   then return jsonb_build_object('blocking_reasons',jsonb_build_array('delivery_review_required'));end if;
 select * into billing from rr_lease_private.current_company_billing where load_id=trip.id;
 if coalesce(billing.status,'none')<>'none' or billing.invoice_number is not null
   or exists(select from rr_lease_private.company_packet_attempts where load_id=trip.id)
   or exists(select from rr_lease_private.company_invoice_drafts where load_id=trip.id)
   or exists(select from rr_lease_private.invoice_requests where load_id=trip.id)
   or exists(select from public.rr_lease_factoring where load_id=trip.id)
   or exists(select from public.rr_lease_documents where load_id=trip.id and kind='invoice') then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('existing_invoice_requires_review'));end if;
 draft:=rr_lease_private.packet_draft(owner_,null,1,trip.id)->0;
 if draft->>'status' is distinct from 'ready' or draft->'blocking_reasons' is distinct from '[]'::jsonb
   or draft->>'gross_cents' is distinct from trip.gross_cents::text
   or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
         where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null)) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('approved_rate_and_pods_required'));end if;
 if p_sources is null or p_charges is null then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('signed_documents_and_charges_review_required'));end if;
 if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 2 and 20
   or jsonb_typeof(p_charges) is distinct from 'object' or octet_length(p_charges::text)>20000
   or p_charges->>'freightCents' is distinct from trip.gross_cents::text
   or coalesce(p_charges->>'lumperDecision','') not in ('none','broker','carrier')
   or jsonb_typeof(p_charges->'lumperIncluded') is distinct from 'boolean'
   or jsonb_typeof(p_charges->'receipts') is distinct from 'array'
   or jsonb_array_length(p_charges->'receipts')>18
   or (nullif(p_charges->>'revisedRateId','') is not null and
   p_charges->>'revisedRateId' is distinct from rr_lease_private.lumper_current_approval(trip.id)->>'document_id') then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 for rec in select value from jsonb_array_elements(p_charges->'receipts') loop
   if coalesce(rec->>'cents','')!~'^[1-9][0-9]{0,10}$'
     or rec->>'payer' is distinct from p_charges->>'lumperDecision'
     or (rec->>'treatment'='reimburse' and p_charges->'lumperIncluded'<>'false'::jsonb)
     or (rec->>'treatment'='included' and p_charges->'lumperIncluded'<>'true'::jsonb)
     or coalesce(rec->>'reference','')!~'^[ -~]{0,64}$'
     then return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
   if rec->>'treatment'='reimburse' then extra_:=extra_+(rec->>'cents')::bigint;end if;
 end loop;
 if (p_charges->>'lumperDecision'='none' and jsonb_array_length(p_charges->'receipts')<>0)
   or (p_charges->>'lumperDecision'='carrier' and jsonb_array_length(p_charges->'receipts')=0) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 -- Every existing driver report must agree with the exact owner-reviewed receipt.
 for report in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id loop
   if report.payer='broker' and report.document_id is null and report.amount_cents=0
     and p_charges->>'lumperDecision'='broker' then continue; end if;
   if (report.payer<>'none' and (report.payer is distinct from p_charges->>'lumperDecision' or not exists(
      select from jsonb_array_elements(p_charges->'receipts') r where r->>'docId'=report.document_id::text
       and r->>'cents'=report.amount_cents::text and r->>'payer'=report.payer))) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('driver_lumper_report_changed'));end if;
 end loop;
 total_:=trip.gross_cents+extra_;
 packet:=jsonb_build_object('sources',p_sources,'receipts',p_charges->'receipts',
   'freightCents',trip.gross_cents,'totalCents',total_);
 if rr_lease_private.packet_sources_ok(trip,owner_,draft,packet) is not true then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));end if;
 for src in select value from jsonb_array_elements(p_sources) loop
   select * into doc from public.rr_lease_documents where id=(src->>'id')::uuid and load_id=trip.id;
   if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('document_unavailable'));end if;
   select * into scan from rr_lease_private.company_scan_versions where document_id=doc.id and load_id=trip.id
     and carrier_user_id=owner_ and original_sha256=doc.sha256 order by revision desc limit 1;
   if coalesce(scan.byte_size,doc.byte_size) not between 1 and 12582912
     or (scan.sha256 is null and (doc.mime_type<>'application/pdf' or doc.storage_backend<>'database'))
     or (scan.sha256 is not null and scan.pdf is null) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('unsupported_document'));end if;
   bytes_:=bytes_+coalesce(scan.byte_size,doc.byte_size);
   docs:=docs||jsonb_build_array(to_jsonb(doc));
   files:=files||jsonb_build_array(jsonb_build_object('id',doc.id,'revision',coalesce(scan.revision,0),
     'corrected',scan.sha256 is not null,'sha256',coalesce(scan.sha256,doc.sha256),
     'size',coalesce(scan.byte_size,doc.byte_size),'mime','application/pdf','backend','inline'));
 end loop;
 if bytes_>12582912 then return jsonb_build_object('blocking_reasons',jsonb_build_array('packet_too_large'));end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.stop_key),'[]') into reports
   from rr_lease_private.delivery_lumper_reports r where load_id=trip.id;
 snapshot:=jsonb_build_object('load',jsonb_build_object('id',trip.id,'load_number',trip.load_number,'load_type',trip.load_type,
   'billing_channel',trip.billing_channel,'status',trip.status,'cancelled_at',trip.cancelled_at,'broker_name',trip.broker_name,
   'gross_cents',trip.gross_cents,'actual_delivery_date',trip.actual_delivery_date,'final_pod_id',trip.final_pod_id,
   'pickup_address',trip.pickup_address,'delivery_address',trip.delivery_address,'broker_rules',trip.broker_rules),
   'draft',draft,'billing',jsonb_build_object('load_id',trip.id,'status','none','revision',coalesce(billing.revision,0),'invoice_number',null),
   'ratecon',docs->0,'documents',docs,'charges',p_charges,'files',files,'reports',reports);
 return jsonb_build_object('blocking_reasons','[]'::jsonb,'snapshot',snapshot,
   'evidence_hash',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'total_cents',total_);
exception when invalid_text_representation or numeric_value_out_of_range then
 return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));
end $function$;
CREATE OR REPLACE FUNCTION public.rr_company_auto_invoice_next(p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs;
 evidence jsonb; input_ jsonb; file_ jsonb; files_ jsonb:='[]'; bytes_ bytea;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return null;end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=office for update; if not found or rr_dispatch_private.rate_mail_lease(p_lease) is distinct from office then raise exception 'Inactive company lease';end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where owner_id=office
   and (status in ('pending','ready') or (status='preparing' and claimed_at<now()-interval '5 minutes'))
   and packet_claim_id is null and rr_lease_private.invoice_due(load_id) and not rr_lease_private.product_return_open(load_id) order by reviewed_at limit 1 for update skip locked;
 if not found then return null;end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if not rr_lease_private.invoice_due(j.load_id) or rr_lease_private.product_return_open(j.load_id) then return null;end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then
   update rr_lease_private.company_auto_invoice_jobs set status='held',reason=coalesce(evidence#>>'{blocking_reasons,0}','source_changed'),updated_at=clock_timestamp() where id=j.id;
   return jsonb_build_object('status','held','job_id',j.id);end if;
 input_:=evidence->'snapshot';
 for file_ in select value from jsonb_array_elements(input_->'files') loop
   if (file_->>'corrected')::boolean then
     select pdf into bytes_ from rr_lease_private.company_scan_versions where document_id=(file_->>'id')::uuid and revision=(file_->>'revision')::integer;
   else
     select string_agg(bytes,''::bytea order by chunk_index) into bytes_ from rr_lease_private.document_chunks where document_id=(file_->>'id')::uuid;
   end if;
   if bytes_ is null or octet_length(bytes_)<>(file_->>'size')::integer or encode(sha256(bytes_),'hex')<>file_->>'sha256'
     or substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8') then
     update rr_lease_private.company_auto_invoice_jobs set status='held',reason='document_unavailable',updated_at=clock_timestamp() where id=j.id;
     return jsonb_build_object('status','held','job_id',j.id);end if;
   files_:=files_||jsonb_build_array(file_||jsonb_build_object('bytes',translate(encode(bytes_,'base64'),E'\n','')));
 end loop;
 update rr_lease_private.company_auto_invoice_jobs set status='preparing',reason=null,claim_lease=p_lease,
   claimed_at=clock_timestamp(),updated_at=clock_timestamp(),packet=null,pdf=null where id=j.id;
 return jsonb_build_object('status','claimed','job_id',j.id,
   'input',(input_-'files'-'reports')||jsonb_build_object('date',to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')),'files',files_);
end $function$;
CREATE OR REPLACE FUNCTION public.rr_company_auto_invoice_ready(p_lease uuid, p_job_id uuid, p_packet jsonb, p_pdf text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs;
 evidence jsonb; bytes_ bytea;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return 'stale';end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=office for update; if not found or rr_dispatch_private.rate_mail_lease(p_lease) is distinct from office then raise exception 'Inactive company lease';end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and owner_id=office
   and claim_lease=p_lease and status='preparing' and packet_claim_id is null for update;
 if not found then return 'stale';end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if not rr_lease_private.invoice_due(j.load_id) or rr_lease_private.product_return_open(j.load_id) then
   update rr_lease_private.company_auto_invoice_jobs set status='pending',claim_lease=null,
     claimed_at=null,updated_at=clock_timestamp() where id=j.id;
   return 'stale';
 end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then return 'stale';end if;
 if p_pdf is null or length(p_pdf)>4194304 or jsonb_typeof(p_packet) is distinct from 'object' then return 'stale';end if;
 bytes_:=decode(p_pdf,'base64');
 if octet_length(bytes_) not between 12 and 2883584 or substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8')
   or position(convert_to('%%EOF','UTF8') in substring(bytes_ from greatest(1,octet_length(bytes_)-32)))=0
   or p_packet->>'sha256' is distinct from encode(sha256(bytes_),'hex')
   or p_packet->'sources' is distinct from j.sources or p_packet->'receipts' is distinct from j.charges->'receipts'
   or p_packet->>'number' is distinct from 'NEX-'||(evidence#>>'{snapshot,load,load_number}')
   or p_packet->>'date' is distinct from to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')
   or p_packet->>'revision' is distinct from evidence#>>'{snapshot,billing,revision}'
   or p_packet->>'grossCents' is distinct from evidence#>>'{snapshot,load,gross_cents}'
   or p_packet->>'freightCents' is distinct from j.charges->>'freightCents'
   or p_packet->>'totalCents' is distinct from evidence->>'total_cents' then return 'stale';end if;
 update rr_lease_private.company_auto_invoice_jobs set status='ready',packet=p_packet,pdf=bytes_,updated_at=clock_timestamp() where id=j.id;
 return 'ready';
exception when invalid_parameter_value or invalid_text_representation then return 'stale';
end $function$;
CREATE OR REPLACE FUNCTION public.rr_company_auto_invoice_send_claim(p_lease uuid, p_job_id uuid, p_packet jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs; evidence jsonb; result jsonb;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}';end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=office for update; if not found or rr_dispatch_private.rate_mail_lease(p_lease) is distinct from office then raise exception 'Inactive company lease';end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and owner_id=office and claim_lease=p_lease for update;
 if not found or j.status<>'ready' or j.packet_claim_id is not null or j.packet is distinct from p_packet or j.pdf is null then return '{"status":"stale"}';end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if not rr_lease_private.invoice_due(j.load_id) or rr_lease_private.product_return_open(j.load_id) then return '{"status":"held"}';end if;
 if exists(select from rr_lease_private.final_pod_queue w where w.load_id=j.load_id and w.review_id=j.review_id and w.state<>'queued') then
 update rr_lease_private.company_auto_invoice_jobs set status='held',reason='office_change',updated_at=clock_timestamp() where id=j.id;
 return '{"status":"stale"}';end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then return '{"status":"stale"}';end if;
 result:=public.rr_company_packet_claim(office,j.load_id,p_packet);
 if result->>'status'='claimed' then
   update rr_lease_private.company_auto_invoice_jobs set status='sending',packet_claim_id=(result->>'claim_id')::uuid,
     claimed_at=clock_timestamp(),updated_at=clock_timestamp() where id=j.id;
 end if;
 return result;
end $function$;

revoke all on function rr_lease_private.invoice_finished(uuid),rr_lease_private.reset_invoice_clock(uuid),rr_lease_private.invoice_due(uuid),rr_lease_private.sync_invoice_review_clock(),rr_lease_private.watch_final_pod() from public,anon,authenticated;
revoke all on function public.rr_load_invoice_clock(uuid,boolean) from public,anon;
grant execute on function public.rr_load_invoice_clock(uuid,boolean) to authenticated;
create or replace function rr_lease_private.retry_invoice_on_close() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- watch_final_load already schedules the same close, without skipping the quiet period.
 perform rr_lease_private.reset_invoice_clock(new.id);return new;
end $$;
create or replace trigger watch_final_finish after insert or update or delete on rr_lease_private.driver_stop_completions for each row execute function rr_lease_private.watch_final_pod();
create or replace trigger watch_final_return after insert or update of resolved_at,photos,note or delete on rr_lease_private.product_returns for each row execute function rr_lease_private.watch_final_pod();
create or replace trigger watch_final_lumper after insert on rr_lease_private.delivery_lumper_reports for each row execute function rr_lease_private.watch_final_pod();
create or replace trigger watch_final_clearance after insert or update or delete on rr_lease_private.terminal_stop_progress for each row execute function rr_lease_private.watch_final_pod();
create or replace trigger watch_final_review after insert or update of review_id on rr_lease_private.company_auto_invoice_jobs for each row execute function rr_lease_private.sync_invoice_review_clock();
notify pgrst,'reload schema';
