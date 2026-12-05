begin;
set local lock_timeout = '4s';

-- Related read policies for settlements, adjustments, costs, and private storage objects already traverse these RLS rows.
alter policy rr_operator_read on public.rr_lease_operators using (
  driver_user_id=(select auth.uid()) or rr_lease_private.company_access(carrier_user_id,(select auth.uid()))
);
-- Personal digital wallet visibility continues to require the actual operator or owner.
alter policy rr_lease_read_wallet on public.rr_lease_wallet_documents using (
  is_ready and exists(select from public.rr_lease_operators o where o.id=rr_lease_wallet_documents.operator_id
    and (select auth.uid()) in (o.carrier_user_id,o.driver_user_id))
);
alter policy rr_lease_read_wallet_requirements on public.rr_lease_wallet_requirements using (
  active and exists(select from public.rr_lease_operators o where o.id=rr_lease_wallet_requirements.operator_id
    and (select auth.uid()) in (o.carrier_user_id,o.driver_user_id))
);
alter policy rr_load_read on public.rr_lease_loads using (
  exists(select from public.rr_lease_operators o where o.id=rr_lease_loads.operator_id
    and (rr_lease_private.company_access(o.carrier_user_id,(select auth.uid())) or rr_lease_loads.status<>'staging'))
);
alter policy rr_document_read on public.rr_lease_documents using (
  exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=rr_lease_documents.load_id and (rr_lease_private.company_access(o.carrier_user_id,(select auth.uid()))
      or (rr_lease_documents.operator_visible and rr_lease_documents.is_ready)))
);
alter policy rr_lease_own_expenses_read on public.rr_lease_owner_expenses using (
  exists(select from public.rr_lease_operators o where o.id=rr_lease_owner_expenses.operator_id
    and o.workspace_kind='carrier' and rr_lease_private.company_access(o.carrier_user_id,(select auth.uid())))
);
alter policy rr_phase1_amazon_owner_read on public.rr_lease_amazon_import_rows using (
  rr_lease_private.company_access(carrier_user_id,(select auth.uid()))
);
alter policy rr_step3_maintenance_members_read on public.rr_driver_tool_records using (
  kind='maintenance' and exists(select from public.rr_lease_operators o where o.id=rr_driver_tool_records.operator_id
    and (rr_lease_private.company_access(o.carrier_user_id,(select auth.uid())) or o.driver_user_id=(select auth.uid())))
);

-- Preserve the deployed function signatures, execute grants and complete business logic.
-- Change only each listed authorization predicate. Abort atomically on unexpected definitions.
create function pg_temp.company_predicate(target regprocedure, old_sql text, new_sql text, expected integer)
returns void language plpgsql set search_path='' as $$
declare definition text:=pg_get_functiondef(target);
begin
  if (length(definition)-length(replace(definition,old_sql,'')))/length(old_sql)<>expected then
    raise exception 'Unexpected authorization predicate for %',target;
  end if;
  execute replace(definition,old_sql,new_sql);
end $$;

-- Opening the personal driver portal still returns actual owner/driver workspaces only.
select pg_temp.company_predicate(
  'public.rr_lease_open_driver_workspace()',
  'from public.rr_lease_operators as o
    order by',
  'from public.rr_lease_operators as o
    where auth.uid() in (o.driver_user_id,o.carrier_user_id)
    order by', 1);

-- Dispatch load tools, scoped originals, driver notices and POD receipts.
select pg_temp.company_predicate(
  'public.rr_company_edit_load(uuid,uuid,timestamp with time zone,jsonb)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_company_move_stop_pod(uuid,uuid,uuid,text,text)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_driver_route(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 2);
select pg_temp.company_predicate(
  'public.rr_driver_open_terminal_loads(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_download_chunk(uuid,integer)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_start_my_staged_freight(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_correction_loads(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_workflow_original(uuid,integer)',
  'q.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(q.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_driver_stop_mail_receipts(uuid)',
  'o.carrier_user_id=u.id',
  'rr_lease_private.company_access(o.carrier_user_id,u.id)', 1);
select pg_temp.company_predicate(
  'public.rr_lease_driver_stop_done(uuid,text)',
  'o.carrier_user_id = actor_id',
  'rr_lease_private.company_access(o.carrier_user_id,actor_id)', 1);
select pg_temp.company_predicate(
  'public.rr_driver_terminal_step(uuid,text,text)',
  'o.carrier_user_id=actor',
  '(o.carrier_user_id=actor or (p_action=''complete'' and rr_lease_private.company_access(o.carrier_user_id,actor)))', 1);
select pg_temp.company_predicate(
  'public.rr_driver_notice_publish(uuid,text,text,text,text)',
  'c.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(c.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'rr_lease_private.driver_notice_workspace(uuid)',
  'auth.uid() in (o.driver_user_id,o.carrier_user_id)',
  '(rr_lease_private.company_access(o.carrier_user_id,auth.uid()) or o.driver_user_id=auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_addendum(uuid,uuid,text,text,text,text)',
  'o.carrier_user_id=actor_id',
  'rr_lease_private.company_access(o.carrier_user_id,actor_id)', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_cover_delivery(uuid,integer,integer,uuid,uuid)',
  'known_total int;',
  'known_total int; owner_id uuid;', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_cover_delivery(uuid,integer,integer,uuid,uuid)',
  'select dr.delivery_total into known_total',
  'select dr.delivery_total,o.carrier_user_id into known_total,owner_id', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_cover_delivery(uuid,integer,integer,uuid,uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_cover_delivery(uuid,integer,integer,uuid,uuid)',
  'm.carrier_user_id=auth.uid()',
  'm.carrier_user_id=owner_id', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_mail_reconcile(uuid,boolean,text)',
  'where document_id=p_document and carrier_user_id=auth.uid()',
  'where document_id=p_document and rr_lease_private.company_access(pod_mail_outbox.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_pod_mail_reconcile(uuid,boolean,text)',
  'c.carrier_user_id=auth.uid()',
  'c.carrier_user_id=pod_mail_outbox.carrier_user_id', 1);

-- Preserve the authenticated person for actions and derive financial reads from the assigned company.
select pg_temp.company_predicate(
  'rr_lease_private.phase1_driver_entries()',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'rr_lease_private.phase1_ledger_totals(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'rr_lease_private.phase1_invoice_breakdown(uuid,uuid,boolean)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_own_pay_weeks(uuid)',
  'o.carrier_user_id=auth.uid()',
  'rr_lease_private.company_access(o.carrier_user_id,auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_owner_legacy_loads(uuid)',
  'carrier_user_id=(select auth.uid())',
  'rr_lease_private.company_access(carrier_user_id,(select auth.uid()))', 1);
select pg_temp.company_predicate(
  'public.rr_lease_driver_weekly_cost_rates(uuid,date)',
  '(select auth.uid()) in (o.carrier_user_id, o.driver_user_id)',
  '(rr_lease_private.company_access(o.carrier_user_id,auth.uid()) or o.driver_user_id=auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_maintenance_receipt_history(uuid)',
  'auth.uid() in (o.carrier_user_id,o.driver_user_id)',
  '(rr_lease_private.company_access(o.carrier_user_id,auth.uid()) or o.driver_user_id=auth.uid())', 1);
select pg_temp.company_predicate(
  'public.rr_lease_step3_maintenance_original(uuid)',
  'auth.uid() in(o.carrier_user_id,o.driver_user_id)',
  '(rr_lease_private.company_access(o.carrier_user_id,auth.uid()) or o.driver_user_id=auth.uid())', 1);

drop function pg_temp.company_predicate(regprocedure,text,text,integer);
notify pgrst,'reload schema';
commit;
