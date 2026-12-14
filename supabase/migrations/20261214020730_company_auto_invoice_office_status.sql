-- Preserve authorized office manual sharing while keeping automation approval
-- owner-only. Office reads are restricted to one already accessible owner load;
-- the global list, settings, reviews, claims and revocation remain private.
-- Owner-verified non-submission restores manual sending only after the linked
-- reservation is retryable, with no provider receipt or another active attempt.
-- The original automatic job remains claim-bound and can never auto-retry.
begin;
set local lock_timeout='4s';

create or replace function public.rr_company_auto_invoice_status(p_load_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404'; s rr_lease_private.company_auto_invoice_settings; rows_ jsonb; is_owner boolean:=coalesce(auth.uid()=owner_,false);
begin
 if not is_owner and (p_load_id is null or auth.uid() is null or not exists(
   select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
   where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null
     and rr_lease_private.company_access(owner_,auth.uid()))) then
   return '{"owner":false,"enabled":false,"loads":[]}';
 end if;
 select * into s from rr_lease_private.company_auto_invoice_settings where owner_id=owner_;
 select coalesce(jsonb_agg(x.item order by x.delivered_at desc),'[]') into rows_ from (
   select d.delivered_at,jsonb_build_object('load_id',l.id,'load_number',l.load_number,
     'manual_allowed',j.id is null or (j.status='held' and j.packet_claim_id is null) or coalesce(
       a.status='retry' and not exists(select from rr_lease_private.company_resend_invoice_receipts r where r.claim_id=a.claim_id)
       and not exists(select from rr_lease_private.company_packet_attempts newer where newer.load_id=l.id
         and newer.claim_id<>a.claim_id and newer.status in ('sending','review','accepted')),false),
     'can_revoke',is_owner and j.id is not null and j.packet_claim_id is null and j.status in ('pending','preparing','ready','held'),
     'can_review',is_owner and coalesce(s.enabled and d.enabled_at=s.enabled_at and (j.id is null or (j.packet_claim_id is null and j.status not in ('sending','submitted','review'))),false),
     'status',case when a.status='accepted' then 'submitted' when j.status='sending' and j.claimed_at<now()-interval '5 minutes' then 'review' else coalesce(j.status,'none') end,
     'blocking_reasons',case when a.status='accepted' then '[]'::jsonb when j.status in ('submitted','sending','review') then
       case when j.status='review' then jsonb_build_array(coalesce(j.reason,'submission_uncertain')) else '[]'::jsonb end
       when j.reason is not null then jsonb_build_array(j.reason)
       else rr_lease_private.company_auto_invoice_evidence(l.id,j.sources,j.charges)->'blocking_reasons' end,
     'reviewed_at',case when is_owner then j.reviewed_at end,'claim_id',case when is_owner then j.packet_claim_id end) item
   from public.rr_lease_loads l left join rr_lease_private.company_auto_invoice_deliveries d on d.load_id=l.id
   join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=owner_ and o.company_archived_at is null
   left join rr_lease_private.company_auto_invoice_jobs j on j.load_id=l.id
   left join rr_lease_private.company_packet_attempts a on a.claim_id=j.packet_claim_id
   where (p_load_id is not null and l.id=p_load_id) or (p_load_id is null and d.owner_id=owner_ and d.enabled_at=s.enabled_at)
   order by d.delivered_at desc limit 20
 ) x;
 return jsonb_build_object('owner',is_owner,'enabled',is_owner and coalesce(s.enabled,false),'enabled_at',case when is_owner then s.enabled_at end,
  'recipient','ffg@firstlinefundinggroup.com','future_only',true,'loads',rows_);
end $$;
revoke all on function public.rr_company_auto_invoice_status(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_auto_invoice_status(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
