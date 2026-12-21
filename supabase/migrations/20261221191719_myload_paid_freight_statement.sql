-- A manual confirmation freezes its own week even when the working ledger
-- is still a draft. Do not publish reviewed_week, office evidence or hashes.
create function rr_lease_private.driver_paid_freight_statement(p_operator_id uuid, p_week date)
returns jsonb language plpgsql stable security definer set search_path = ''
as $body$
declare
  payment public.rr_lease_freight_payments;
  w jsonb;
  result jsonb;
  section text;
  fields text[];
  items jsonb;
begin
  select p.* into payment
    from public.rr_lease_freight_payments p
    join public.rr_lease_operators o on o.id=p.operator_id
   where p.operator_id=p_operator_id and p.week_start=p_week
     and o.workspace_kind='leased' and o.company_archived_at is null
     and auth.uid() is not null and auth.uid() in (o.driver_user_id,o.carrier_user_id)
     and p.payment_amount_cents>0 and p.paid_at<=now();
  if not found then return null; end if;
  w:=payment.reviewed_week;
  if w->>'operator_id' is distinct from p_operator_id::text
     or w->>'week_start' is distinct from to_char(p_week,'YYYY-MM-DD')
     or w->>'status' is distinct from 'draft' then return null; end if;
  if rr_lease_private.freight_payment_net(w) is distinct from payment.payment_amount_cents
    then return null; end if;

  result:=jsonb_build_object(
    'operator_id',payment.operator_id,'week_start',payment.week_start,
    'payment_amount_cents',payment.payment_amount_cents,'paid_at',payment.paid_at,
    'driver_name',w->>'driver_name','company_name',w->>'company_name',
    'status',w->>'status','settlement_id',w->>'settlement_id','eligible',w->'eligible');
  -- Omit absent fields (notably cutoff_week on legacy weeks). Explicit allow
  -- lists keep new office-only fields out of the driver's response.
  for section,fields in select * from (values
    ('loads',array['id','load_number','broker_name','load_type','status','gross_cents','share_bps',
      'settlement_id','delivery_date','actual_delivery_date','completed_at','all_stops_done','date_source',
      'cutoff_week','prior_week','pod_complete','billing_channel','billing_status','ledger_mode','cancelled_at']),
    ('ledger',array['id','status','entry_type','paid_by','description','load_id','fee_bps','amount_cents',
      'driver_effect_cents','purchased_on','settlement_id','source_wallet_document_id','reversal_of_id']),
    ('receipts',array['id','issued_on','deferred_to','cutoff_week','is_ready','is_current']),
    ('schedules',array['kind','source','first_week','last_week','weekly_cents','paid_by']),
    ('reviews',array['kind','outcome']),
    ('extras',array['kind','description','amount_cents'])
  ) as projection(name,keys) loop
    select coalesce(jsonb_agg(
      (select jsonb_object_agg(k,v) from jsonb_each(item) pair(k,v) where k=any(fields))
      order by ord),'[]'::jsonb) into items
      from jsonb_array_elements(w->section) with ordinality as src(item,ord);
    result:=result||jsonb_build_object(section,items);
  end loop;
  return result;
end
$body$;

revoke all on function rr_lease_private.driver_paid_freight_statement(uuid,date) from public,anon,authenticated;
grant execute on function rr_lease_private.driver_paid_freight_statement(uuid,date) to authenticated;

-- Pre-bind the private helper without granting schema access. The outer
-- receipt lookup also enforces the caller's normal payment visibility.
create function public.rr_lease_paid_freight_statement(p_operator_id uuid, p_week date)
returns jsonb language sql stable security invoker set search_path = ''
return (select rr_lease_private.driver_paid_freight_statement(p.operator_id,p.week_start)
          from public.rr_lease_freight_payments p
         where p.operator_id=p_operator_id and p.week_start=p_week);
revoke all on function public.rr_lease_paid_freight_statement(uuid,date) from public,anon,authenticated;
grant execute on function public.rr_lease_paid_freight_statement(uuid,date) to authenticated;
notify pgrst, 'reload schema';
