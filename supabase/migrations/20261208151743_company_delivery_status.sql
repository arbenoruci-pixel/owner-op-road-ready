-- Outlook accepts a submission before transport checks finish. Correlate any
-- failure/receipt to this submission, independent of funding and payment marks.
create index rr_packet_delivery_evidence on public.rr_lease_audit_events(entity_id,operator_id)
  where entity_type='load' and event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_RECEIVED');

-- Keep the existing company scoping, funding checks, grants and edit guards.
-- Never project the private reference, sender information or raw email headers.
do $install$
declare
  fn regprocedure:='public.rr_company_billing_status(uuid[])'::regprocedure;
  body text; revised text;
begin
  select prosrc into strict body from pg_proc where oid=fn;
  if md5(body)<>'1eaf1eb077571fb2eb00f3488620200d' then
    raise exception 'Review changed billing status definition';
  end if;
  revised:=replace(body,'l.gross_cents
    from public.rr_lease_loads','l.gross_cents,o.company_archived_at
    from public.rr_lease_loads');
  revised:=replace(revised,'s.*,a.total_cents', $part$s.*,
      case when b.source='outlook' and b.status='invoiced' and f.load_id is null then
        case when (delivery.received_at is not null and nullif(btrim(delivery.receipt_reference),'') is not null)
                    or report.received then 'received'
             when report.failed then 'failed' else 'pending' end
      end as delivery_result,a.total_cents$part$);
  revised:=replace(revised,'left join rr_lease_private.company_packet_attempts a on',
    $part$left join lateral (
       -- Restoring an invoice after undoing a manual payment retains its
       -- submission. A new send has its own timestamp and evidence revision.
       select h.revision,h.received_at,h.receipt_reference
       from rr_lease_private.company_billing_events h
       where b.source='outlook' and b.status='invoiced' and h.load_id=s.id
         and h.carrier_user_id=s.carrier_user_id and h.source='outlook'
         and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents
         and h.invoiced_at=b.invoiced_at and h.sent_reference is not null
       order by h.revision desc limit 1
     ) delivery on true
     left join lateral (
       select bool_or(x.event_type='COMPANY_PACKET_RECEIVED') as received,
              bool_or(x.event_type='COMPANY_PACKET_BOUNCED') as failed
       from public.rr_lease_audit_events x
       where x.entity_id=s.id and x.operator_id=s.operator_id and x.entity_type='load'
         and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_RECEIVED')
         and x.after_data->>'invoice'=b.invoice_number
         and x.after_data->>'billingRevision'=delivery.revision::text
     ) report on true
     left join rr_lease_private.company_packet_attempts a on$part$);
  revised:=replace(revised,'''paid_at'',coalesce(confirmed_at,manual_paid),',
    $part$'paid_at',coalesce(confirmed_at,manual_paid),
    'firstlineDelivery',case when confirmed_at is null and manual_paid is null then delivery_result end,
    'canConfirmDelivery',coalesce(delivery_result in ('pending','failed') and confirmed_at is null
       and manual_paid is null and company_archived_at is null and carrier_user_id=auth.uid(),false),$part$);
  execute replace(pg_get_functiondef(fn),body,revised);
end $install$;

-- Only the active carrier owner may attest to an explicit response. This is
-- append-only. Neither outcome sends mail, unlocks duplication or marks paid.
create function public.rr_company_confirm_delivery(p_load_id uuid,p_revision integer,p_outcome text,p_reference text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  owner_id_ uuid:=auth.uid(); operator_id_ uuid; current_row jsonb;
  reference_ text:=btrim(p_reference); evidence_revision integer;
begin
  if owner_id_ is null or p_outcome is null or p_outcome not in ('received','failed')
    or reference_ is null or length(reference_) not between 8 and 250
    or reference_ ~ '[[:cntrl:]]' or reference_ !~ '[[:alnum:]]' then return false; end if;
  if not exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
       where l.id=p_load_id and o.carrier_user_id=owner_id_ and o.company_archived_at is null) then return false; end if;
  perform rr_lease_private.lock_company_team(owner_id_);
  select o.id into operator_id_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_id_ and o.company_archived_at is null for update of l;
  if not found then return false; end if;
  current_row:=public.rr_company_billing_status(array[p_load_id])->0;
  if (current_row->>'canConfirmDelivery')::boolean is not true
    or p_revision is distinct from (current_row->>'revision')::integer
    or (current_row->>'firstlineDelivery'='failed' and p_outcome<>'received') then return false; end if;
  select h.revision into evidence_revision
    from rr_lease_private.company_billing_events h join rr_lease_private.company_billing_events b
      on b.load_id=h.load_id and b.revision=p_revision and b.carrier_user_id=h.carrier_user_id
    where h.load_id=p_load_id and h.carrier_user_id=owner_id_ and h.source='outlook'
      and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents
      and h.invoiced_at=b.invoiced_at and h.sent_reference is not null
    order by h.revision desc limit 1;
  if not found then return false; end if;
  insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,db_role,after_data)
    values(operator_id_,'load',p_load_id,
      case when p_outcome='received' then 'COMPANY_PACKET_RECEIVED' else 'COMPANY_PACKET_BOUNCED' end,
      owner_id_,current_user,jsonb_build_object('billingRevision',evidence_revision,'invoice',current_row->>'invoice_number',
        'ownerReference',reference_));
  return true;
end $$;
revoke all on function public.rr_company_confirm_delivery(uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_confirm_delivery(uuid,integer,text,text) to authenticated;
