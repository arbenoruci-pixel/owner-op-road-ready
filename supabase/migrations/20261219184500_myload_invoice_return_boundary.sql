-- MyLoad only. No existing invoice, assignment, return, or mail is replayed.
-- The automatic path must serialize the blank reference the same way as
-- owner review and the PDF worker. Keep the exact array comparison in ready().
do $patch$
declare
 f text:=pg_get_functiondef('rr_lease_private.process_final_pod(uuid)'::regprocedure);
 before_ text:=$old$'treatment','records','reference',''$old$;
 after_ text:=$new$'treatment','records','reference',null$new$;
begin
 if cardinality(string_to_array(f,before_))=2 then
   execute replace(f,before_,after_);
 elsif strpos(f,after_)=0 then
   raise exception 'Unexpected automatic invoice receipt source';
 end if;
end $patch$;

-- One final, single-use permission to contact the provider, after archival.
-- A return and a permission compete for the same carrier and load locks.
alter table rr_lease_private.company_packet_attempts
 add column if not exists dispatch_started_at timestamptz,
 add column if not exists dispatch_invalidated_at timestamptz;

-- Keep every existing quiet-hour trigger. A document edit after packet claim
-- invalidates that claim too. The worker writes its own invoice at this stage.
CREATE OR REPLACE FUNCTION rr_lease_private.watch_final_pod()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k uuid;
begin
 if tg_op='UPDATE' and (to_jsonb(new)-'updated_at')=(to_jsonb(old)-'updated_at') then return null;end if;
 if tg_table_name='rr_lease_loads' then k:=new.id;
 else k:=case when tg_op='DELETE' then old.load_id else new.load_id end;
 end if;
 perform rr_lease_private.reset_invoice_clock(k);
 if tg_table_name<>'rr_lease_documents' or
    coalesce(case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end->>'kind','')<>'invoice' then
   update rr_lease_private.company_packet_attempts
     set dispatch_invalidated_at=clock_timestamp()
     where load_id=k and status='sending' and dispatch_started_at is null and dispatch_invalidated_at is null;
 end if;
 if tg_op='UPDATE' and tg_table_name<>'rr_lease_loads' and (to_jsonb(old)->>'load_id')::uuid is distinct from k then
 perform rr_lease_private.reset_invoice_clock((to_jsonb(old)->>'load_id')::uuid);
 update rr_lease_private.company_packet_attempts set dispatch_invalidated_at=clock_timestamp()
   where load_id=(to_jsonb(old)->>'load_id')::uuid and status='sending' and dispatch_started_at is null and dispatch_invalidated_at is null;
 end if;
 return null;
end $function$;

create or replace function public.rr_company_packet_begin_dispatch(p_load_id uuid,p_claim_id uuid,p_sha256 text)
returns text language plpgsql security definer set search_path='' as $gate$
declare
 job rr_lease_private.company_packet_attempts;
 trip public.rr_lease_loads;
 carrier uuid;
begin
 select owner_id into carrier from rr_lease_private.company_packet_attempts
 where claim_id=p_claim_id and load_id=p_load_id;
 if not found then return 'review';end if;
 perform rr_lease_private.step2c_lock_carrier(carrier);
 select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 where l.id=p_load_id and o.carrier_user_id=carrier and o.company_archived_at is null
 for update of l for share of o;
 if not found then return 'review';end if;
 select * into job from rr_lease_private.company_packet_attempts where claim_id=p_claim_id
 and owner_id=carrier and load_id=trip.id for update;
 if not found or job.status<>'sending' or job.dispatch_started_at is not null
   or job.packet_sha256 is distinct from p_sha256 or job.claimed_at<=now()-interval '5 minutes'
   or not exists(select from public.rr_lease_documents d where d.id=job.packet_document_id
     and d.load_id=trip.id and d.kind='invoice' and d.sha256=p_sha256 and d.is_ready)
 then return 'review';end if;
 if rr_lease_private.product_return_open(trip.id) or job.dispatch_invalidated_at is not null
   or trip.status not in ('delivered','closed') or trip.cancelled_at is not null
   or trip.gross_cents is distinct from job.gross_cents or job.invoice_number is distinct from 'NEX-'||trip.load_number
   or exists(select from rr_lease_private.current_company_billing b where b.load_id=trip.id
     and (b.status<>'none' or b.invoice_number is not null or b.revision<>job.billing_revision))
   or exists(select from rr_lease_private.company_auto_invoice_jobs a where a.packet_claim_id=job.claim_id
     and (a.status<>'sending' or rr_lease_private.invoice_finished(trip.id) is not true
       or exists(select from rr_dispatch_private.broker_mail_holds h
         where h.load_id=trip.id and h.owner_id=carrier and h.handled_at is null)
       or exists(select from rr_lease_private.product_returns r where r.load_id=trip.id
         and (r.resolved_at is null or coalesce(cardinality(r.resolution_documents),0)=0))))
 then return 'blocked';end if;
 update rr_lease_private.company_packet_attempts set dispatch_started_at=clock_timestamp() where claim_id=job.claim_id;
 return 'started';
end $gate$;
revoke all on function public.rr_company_packet_begin_dispatch(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_begin_dispatch(uuid,uuid,text) to service_role;

-- A successful return report does not cancel something already accepted.
create or replace function rr_lease_private.return_invoice_state(k uuid) returns text
language sql stable set search_path='' as $state$
 select case
 when exists(select from rr_lease_private.company_billing_events where load_id=k and status in ('invoiced','paid','received'))
  or exists(select from rr_lease_private.company_packet_attempts where load_id=k and status='accepted')
  or exists(select from public.rr_lease_factoring where load_id=k and sent_at is not null) then 'invoiced'
 when exists(select from rr_lease_private.company_packet_attempts where load_id=k and status in ('sending','review'))
  or exists(select from rr_lease_private.company_auto_invoice_jobs where load_id=k and status in ('sending','submitted','review'))
  or exists(select from rr_lease_private.invoice_requests where load_id=k and status in ('sending','accepted','review'))
  or exists(select from public.rr_lease_factoring where load_id=k and sent_at is null) then 'processing'
 when rr_lease_private.product_return_open(k) then 'return'
 else 'unavailable' end
$state$;
revoke all on function rr_lease_private.return_invoice_state(uuid) from public,anon,authenticated,service_role;

-- Photo IDs arriving after a notice was locked belong to dispatch review.
-- Never mutate a claimed message, retry its send, or start a new broker thread.
alter table rr_lease_private.product_returns add column if not exists late_photos uuid[] not null default '{}';

CREATE OR REPLACE FUNCTION public.rr_product_returns(p_load_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'load_id',r.load_id,'load_number',r.load_number,
   'delivery',r.delivery,'stop_key',r.stop_key,'note',r.note,'photos',r.photos,'expected',r.expected,
   'invoice_state',rr_lease_private.return_invoice_state(r.load_id),'late_photos',r.late_photos,
   'state',r.state,'reported_at',r.reported_at,'resolved_at',r.resolved_at)
   order by r.reported_at desc),'[]'::jsonb)
 from rr_lease_private.product_returns r join public.rr_lease_loads l on l.id=r.load_id
 join public.rr_lease_operators o on o.id=l.operator_id
 where (p_load_id is null and r.resolved_at is null or r.load_id=p_load_id)
 and o.carrier_user_id=r.owner_id and
 (rr_lease_private.company_access(r.owner_id,auth.uid()) or
   (p_load_id=r.load_id and o.id=r.operator_id and o.driver_user_id=auth.uid() and o.company_archived_at is null
    and o.workspace_kind='leased' and l.status in ('assigned','picked_up','delivered','closed')))
$function$;

CREATE OR REPLACE FUNCTION public.rr_report_product_return(p_load_id uuid, p_request_id uuid, p_stop_key text, p_note text, p_expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 l public.rr_lease_loads; o public.rr_lease_operators; r rr_lease_private.product_returns;
 stop jsonb; recipient_ text; actor_ uuid:=auth.uid();
begin
 select op.* into o from public.rr_lease_loads x join public.rr_lease_operators op on x.operator_id=op.id
 where x.id=p_load_id and op.company_archived_at is null and op.carrier_user_id=(select carrier_user_id from rr_lease_private.pod_office_mail_transport where singleton)
 and actor_=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end;
 if not found then raise exception 'Assigned driver required' using errcode='42501';end if;
 perform rr_lease_private.step2c_lock_carrier(o.carrier_user_id);
 perform from public.rr_lease_operators op where op.id=o.id and op.company_archived_at is null and op.carrier_user_id=o.carrier_user_id
   and actor_=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end for update;
 if not found then raise exception 'Assignment changed';end if;
 select * into l from public.rr_lease_loads where id=p_load_id and operator_id=o.id
   and load_type='FREIGHT' and status in ('assigned','picked_up','delivered','closed') and cancelled_at is null
   and load_number !~* '^(TEST|QA|DEMO|RR-POD-(LIVE-)?(QA|TEST))[-_]' and coalesce(broker_rules->>'testOnly','false')<>'true'
   and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=p_load_id) for update;
 if not found or p_request_id is null or p_expected is null or p_expected not between 0 and 8
   or length(coalesce(p_note,''))>500 then raise exception 'Invalid return';end if;
 select s into stop from rr_lease_private.route_stops(l) with ordinality as x(s,n)
   where s->>'kind'='delivery' and (p_stop_key is null or s->>'key'=p_stop_key) order by n desc limit 1;
 if stop is null and (p_stop_key is not null or l.status in ('assigned','picked_up')) then raise exception 'Delivery changed';end if;
 select * into r from rr_lease_private.product_returns
   where load_id=l.id and ((actor=actor_ and request_id=p_request_id) or
     (resolved_at is null and stop_key=coalesce(stop->>'key','delivery'))) order by reported_at desc limit 1;
 if not found then
   recipient_:=rr_lease_private.pickup_bol_recipient(l);
   insert into rr_lease_private.product_returns(load_id,operator_id,owner_id,actor,request_id,load_number,broker,recipient,
     stop_key,delivery,note,expected,state,due_at)
   values(l.id,o.id,o.carrier_user_id,actor_,p_request_id,l.load_number,l.broker_name,recipient_,
     coalesce(stop->>'key','delivery'),stop->>'number',btrim(regexp_replace(coalesce(p_note,''),'[[:cntrl:]]',' ','g')),p_expected,
     case when recipient_ is null then 'review' else 'queued' end,
     now()+case when p_expected>0 then interval '2 minutes' else interval '0' end)
   returning * into r;
   if p_expected=0 then perform rr_lease_private.wake_pod_office_mail();end if;
 end if;
 return jsonb_build_object('id',r.id,'invoice_state',rr_lease_private.return_invoice_state(r.load_id),
   'expected',r.expected,'photos',r.photos,'late_photos',r.late_photos,'state',r.state,'resolved_at',r.resolved_at,'own_request',r.actor=actor_ and r.request_id=p_request_id);
end $function$;

CREATE OR REPLACE FUNCTION public.rr_load_invoice_clock(p_load_id uuid, p_adding boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 if rr_lease_private.product_return_open(l.id) then
   return jsonb_build_object('state',rr_lease_private.return_invoice_state(l.id));end if;
 select enabled,enabled_at into en,since_ from rr_lease_private.company_auto_invoice_settings where owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404';
 if en is not true then return jsonb_build_object('state','off');end if;
 if p_adding and exists(select from rr_lease_private.final_pod_queue where load_id=l.id and state in ('waiting','queued') and submitted>=since_) then
   perform rr_lease_private.reset_invoice_clock(l.id);
 end if;
 select * into w from rr_lease_private.final_pod_queue where load_id=l.id and submitted>=since_;
 if not found then return jsonb_build_object('state','unavailable');end if;
 if exists(select from rr_lease_private.company_auto_invoice_jobs j where j.load_id=l.id and j.status in ('sending','submitted','review')) then return jsonb_build_object('state','processing');end if;
 return jsonb_build_object('state',w.state,'due',w.due);
end $function$;

-- Persist a growing prefix after each successful upload. A genuine new
-- photo extends the short urgent-notice timeout. Replays cannot extend it.
create or replace function public.rr_product_return_photos(p_id uuid,p_documents uuid[])
 returns boolean language plpgsql security definer set search_path='' as $photos$
declare r rr_lease_private.product_returns; extra uuid[]; next_photos uuid[];
begin
 select a.* into r from rr_lease_private.product_returns a
 join public.rr_lease_loads l on l.id=a.load_id and l.operator_id=a.operator_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=a.owner_id and o.company_archived_at is null
 where a.id=p_id and a.actor=auth.uid() and a.resolved_at is null
 and auth.uid()=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
 for update of l,a;
 if not found or p_documents is null or cardinality(p_documents) not between 1 and r.expected
   or array_ndims(p_documents)<>1 or array_position(p_documents,null) is not null then return false;end if;
 if (select count(*) from public.rr_lease_documents d join rr_lease_private.load_supplements s on s.document_id=d.id
    where d.id=any(p_documents) and d.load_id=r.load_id and s.actor=r.actor and s.category='return_photo'
    and s.created_at>=r.reported_at and d.is_ready and d.operator_visible and d.kind='supporting'
    and d.storage_backend='database' and d.mime_type in ('image/jpeg','image/png','image/webp')
    and d.byte_size between 1 and 2900000)<>cardinality(p_documents) then raise exception 'Invalid return photo';end if;
 extra:=array(select x from unnest(p_documents) with ordinality p(x,n) where not x=any(r.photos||r.late_photos) order by n);
 if cardinality(extra)>0 then
   if cardinality(r.photos||r.late_photos||extra)>r.expected then return false;end if;
   if r.state='queued' and r.claim_id is null then
     next_photos:=r.photos||extra;
     update rr_lease_private.product_returns set photos=next_photos,
       due_at=clock_timestamp()+case when cardinality(next_photos)=r.expected then interval '0' else interval '2 minutes' end
       where id=r.id;
     if cardinality(next_photos)=r.expected then perform rr_lease_private.wake_pod_office_mail();end if;
     return true;
   end if;
   update rr_lease_private.product_returns set late_photos=r.late_photos||extra where id=r.id;
 end if;
 return p_documents<@r.photos;
end $photos$;

notify pgrst,'reload schema';
