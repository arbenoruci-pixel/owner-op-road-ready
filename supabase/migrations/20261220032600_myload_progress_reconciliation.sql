-- MyLoad projections only. Never rewrite driver events, assignments or billing records.
create or replace function rr_ai_private.myload_progress(raw text, stops jsonb, clipped boolean)
returns text language sql immutable set search_path='' as $$
 with route as (
   select t->>'kind' kind, n, t->>'doneAt' is not null done,
     coalesce((t->>'terminalWorkflow')::boolean,false) terminal,
     coalesce((t->>'pickupReopened')::boolean,false) reopened,
     coalesce((t->>'podLinked')::boolean,false) pod
   from jsonb_array_elements(stops) with ordinality r(t,n)
 ), facts as (
   select bool_or(kind='delivery') drops,
     bool_and(done or (pod and not terminal)) filter(where kind='delivery') covered,
     bool_and(done or not terminal) terminals_closed,
     bool_and(done) filter(where kind='pickup') pickups_done,
     bool_or(reopened) reopened,
     max(n) filter(where kind='delivery') last_drop, max(n) last_stop
   from route
 )
 select case
   when raw not in ('assigned','picked_up','delivered','closed') or clipped is not false then raw
   when reopened then 'assigned'
   when raw in ('delivered','closed') and terminals_closed then raw
   when drops and covered and terminals_closed and last_drop=last_stop then 'delivered'
   when drops and pickups_done then 'picked_up'
   when raw in ('delivered','closed') and not terminals_closed then 'assigned'
   else raw end from facts
$$;
revoke all on function rr_ai_private.myload_progress(text,jsonb,boolean) from public,anon,authenticated;

-- Apply the same evidence to the scheduled scan, interactive review and office notices.
-- Fail on an unexpected upstream definition rather than replacing newer logic.
do $patch$
declare f regprocedure:='rr_ai_private.ops_snapshot_data(uuid,timestamptz)'::regprocedure;
  body text:=pg_get_functiondef(f);
begin
 if (select md5(prosrc) from pg_proc where oid=f)<>'bbc4e2cb8c74744457a91332a99720d1' then raise exception 'Review updated operations snapshot';end if;
 body:=replace(body, $old$'doneAt',case when c.done_at$old$,
   $new$'terminalWorkflow',g.load_id is not null,
     'pickupReopened',exists(select 1 from rr_lease_private.pickup_loading pl
       where pl.load_id=l.id and pl.stop_key=s.stop->>'key' and pl.closed_at is null and pl.opened_by=o.carrier_user_id
       and rr_lease_private.pickup_loading_available(l,pl.stop_key)),
     'doneAt',case when c.done_at$new$);
 body:=replace(body,$old$'status',status,'updatedAt'$old$,
   $new$'rawStatus',status,'status',rr_ai_private.myload_progress(status,stops,truncated),'updatedAt'$new$);
 if position('myload_progress(' in body)=0 or position('pickupReopened' in body)=0 then raise exception 'Missing progress hook';end if;
 execute body;
end $patch$;

-- An old provider issue stays in diagnostics. Move it out of the action list only
-- with an exact packet receipt, matching paid revision and no later contrary evidence.
do $patch$
declare f regprocedure:='rr_ai_private.company_health_status()'::regprocedure;
 body text:=pg_get_functiondef(f);
begin
 if (select md5(prosrc) from pg_proc where oid=f)<>'17962de074a019117627c4a7a98049de' then raise exception 'Review updated health status'; end if;
 body:=replace(body,$old$as "receiptOnFile",$old$,$new$as "receiptOnFile",
      (c.module='invoice_delivery' and c.reason in ('awaiting_provider','bounce_recorded')
       and c.last_seen>=h.last_scan and exists(
         select 1 from rr_lease_private.company_packet_attempts a
         join rr_lease_private.company_billing_events orig on orig.load_id=a.load_id and orig.carrier_user_id=a.owner_id
           and orig.revision=a.billing_revision+1 and orig.invoice_number=a.invoice_number and orig.amount_cents=a.total_cents
           and orig.invoiced_at=a.finished_at and orig.source='outlook' and orig.status='invoiced'
           and orig.sent_reference in ('Outlook accepted '||a.claim_id,'Owner verified in Sent Items '||a.claim_id)
         join rr_lease_private.current_company_billing paid on paid.load_id=orig.load_id and paid.carrier_user_id=orig.carrier_user_id
           and paid.status='paid' and paid.paid_at<=now() and paid.revision>orig.revision and paid.invoice_number=orig.invoice_number
           and paid.amount_cents=orig.amount_cents and paid.invoiced_at=orig.invoiced_at
         join public.rr_lease_audit_events x on x.entity_type='load' and x.entity_id=a.load_id and x.operator_id=l.operator_id
           and x.event_type='COMPANY_PACKET_RECEIVED' and x.after_data->>'invoice'=a.invoice_number
           and x.after_data->>'billingRevision'=orig.revision::text and x.created_at between a.finished_at and now()
         join rr_lease_private.company_resend_invoice_receipts rec on rec.claim_id=a.claim_id and rec.load_id=a.load_id
           and rec.provider_status='submitted' and rec.submitted_at<=x.created_at
         where a.owner_id=office and a.load_id=c.load_id and a.claim_id=c.source_id and a.status='accepted' and l.cancelled_at is null
           and not exists(select 1 from rr_lease_private.company_invoice_bounce_evidence b where b.load_id=a.load_id and b.claim_id=a.claim_id and b.received_at>=x.created_at)
           and not exists(select 1 from public.rr_lease_audit_events y where y.entity_type='load' and y.entity_id=a.load_id
              and y.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
              and y.after_data->>'invoice'=a.invoice_number and y.created_at>=x.created_at)
       )) as "settledReceipt",$new$);
 if position('settledReceipt' in body)=0 then raise exception 'Missing provider hook';end if;
 execute body;
end $patch$;

-- Transactional contract checks with no writes to business records.
do $test$
declare leg jsonb:='[{"kind":"pickup","doneAt":"done"},{"kind":"delivery","podLinked":true}]';
begin
 if rr_ai_private.myload_progress('assigned',leg,false)<>'delivered'
 or rr_ai_private.myload_progress('assigned',leg||'[{"kind":"delivery"}]'::jsonb,false)<>'picked_up'
 or rr_ai_private.myload_progress('assigned',leg,true)<>'assigned'
 or rr_ai_private.myload_progress('assigned',leg||'[{"kind":"pickup"}]'::jsonb,false)='delivered'
 or rr_ai_private.myload_progress('assigned',jsonb_set(leg,'{1,terminalWorkflow}','true'),false)='delivered'
 or rr_ai_private.myload_progress('assigned',jsonb_set(leg,'{0,pickupReopened}','true'),false)='delivered'
 or rr_ai_private.myload_progress('assigned','[]',false)<>'assigned' then
   raise exception 'MyLoad route contract failed';
 end if;
 -- Compile the updated projection without selecting an account.
 perform rr_ai_private.ops_snapshot_data(null,now());
end $test$;
