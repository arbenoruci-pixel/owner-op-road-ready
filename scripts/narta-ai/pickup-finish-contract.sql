-- Synthetic only. Never execute against production.
begin;
update public.rr_lease_loads set test_stops='[
  {"key":"finish","kind":"pickup","terminalRules":{"awaitBrokerOk":false}},
  {"key":"clearance","kind":"pickup","terminalRules":{"awaitBrokerOk":true}},
  {"key":"partial","kind":"pickup","terminalRules":{"awaitBrokerOk":false}},
  {"key":"prior_done","kind":"pickup","terminalRules":{"awaitBrokerOk":false}},
  {"key":"recent","kind":"pickup","terminalRules":{"awaitBrokerOk":false}},
  {"key":"delivery","kind":"delivery","terminalRules":{"awaitBrokerOk":false}}
]'::jsonb where id in ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000032');
insert into rr_lease_private.terminal_stop_progress(load_id,stop_key,checked_in_at,handled_at)
select l.id,s->>'key',now()-interval '40 minutes',now()-interval '30 minutes'
from public.rr_lease_loads l cross join lateral jsonb_array_elements(l.test_stops) s;
insert into rr_lease_private.driver_stop_completions values('00000000-0000-4000-8000-000000000030','prior_done',now()-interval '25 minutes');
insert into rr_lease_private.pickup_mail_packets(id,load_id,source,status,changed_at,stop_key,document_ids,sent_parts,part_ends)
select ('00000000-0000-4000-8000-000000000'||n)::uuid,('00000000-0000-4000-8000-000000000'||load_no)::uuid,'app','accepted',
  now()-case when stop_key='recent' then interval '1 minute' else interval '20 minutes' end,stop_key,
  array['00000000-0000-4000-8000-000000000099'::uuid],1,case when stop_key='partial' then array[1,2] else array[1] end
from (values ('101','030','finish'),('102','030','clearance'),('103','030','partial'),('104','030','prior_done'),('105','030','recent'),('106','030','delivery'),('107','031','finish'),('108','032','finish')) x(n,load_no,stop_key);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare s jsonb;begin
  if not public.rr_company_health_refresh() then raise exception 'Owner scan refused';end if;
  s:=public.rr_company_health_status();
  if s->>'openCount'<>'1' or s->>'verifiedRecoveries'<>'0' or not exists(
    select 1 from jsonb_array_elements(s->'issues') i where i->>'module'='pickup_finish' and i->>'reason'='finish_pending_after_mail' and i->>'loadNumber'='123456'
  ) then raise exception 'Incorrect finish monitoring %',s;end if;
  if has_function_privilege('authenticated','rr_ai_private.health_pickup_finish_observations(uuid,timestamptz)','execute') then raise exception 'Direct owner spoof allowed';end if;
end $$;
reset role;
-- Recovery requires the exact current pickup. An unrelated stop cannot close it.
insert into rr_lease_private.driver_stop_completions values('00000000-0000-4000-8000-000000000030','delivery',clock_timestamp());
set local role authenticated;
do $$declare s jsonb;begin
  perform public.rr_company_health_refresh();s:=public.rr_company_health_status();
  if s->>'openCount'<>'1' or s->>'verifiedRecoveries'<>'0' then raise exception 'Unrelated completion closed incident %',s;end if;
end $$;
reset role;
insert into rr_lease_private.driver_stop_completions values('00000000-0000-4000-8000-000000000030','finish',clock_timestamp());
set local role authenticated;
do $$declare s jsonb;begin
  perform public.rr_company_health_refresh();perform public.rr_company_health_refresh();s:=public.rr_company_health_status();
  if s->>'openCount'<>'0' or s->>'verifiedRecoveries'<>'1' or not exists(
    select 1 from jsonb_array_elements(s->'learned') i where i->>'module'='pickup_finish' and i->>'proof'='existing_pickup_completion'
  ) then raise exception 'Exact completion not learned once %',s;end if;
end $$;
reset role;
-- Clearance that is only now granted must not immediately trigger a stale finish.
update rr_lease_private.terminal_stop_progress set broker_ok_at=clock_timestamp() where load_id='00000000-0000-4000-8000-000000000030' and stop_key='clearance';
set local role authenticated;
do $$begin
  perform public.rr_company_health_refresh();
  if public.rr_company_health_status()->>'openCount'<>'0' then raise exception 'Recent clearance incorrectly flagged';end if;
end $$;
reset role;
rollback;
