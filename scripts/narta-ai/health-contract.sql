begin;
insert into rr_lease_private.pickup_mail_packets values
 ('00000000-0000-4000-8000-000000000040','00000000-0000-4000-8000-000000000030','app','review',now()),
 ('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000031','app','review',now()),
 ('00000000-0000-4000-8000-000000000042','00000000-0000-4000-8000-000000000032','app','review',now());
insert into rr_lease_private.company_resend_invoice_receipts values
 ('00000000-0000-4000-8000-000000000050','00000000-0000-4000-8000-000000000030','bounced',now()-interval '3 hours',now());
insert into rr_lease_private.company_invoice_bounce_evidence values
 ('00000000-0000-4000-8000-000000000050','00000000-0000-4000-8000-000000000030',now());
insert into rr_lease_private.pod_mail_outbox values
 ('00000000-0000-4000-8000-000000000060','00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000001','review',now());
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare s jsonb;begin
  if not public.rr_company_health_refresh() then raise exception 'Owner scan refused';end if;
  s:=public.rr_company_health_status();
  if s->>'openCount'<>'3' or s->>'verifiedRecoveries'<>'0' then raise exception 'Wrong initial cases %',s;end if;
  if exists(select 1 from jsonb_array_elements(s->'issues') i where i->>'loadNumber'<>'123456') then raise exception 'Cross-company or test load leak';end if;
  if has_function_privilege('authenticated','rr_ai_private.refresh_health(uuid)','execute') then raise exception 'Direct owner spoof allowed';end if;
  if has_table_privilege('authenticated','rr_ai_private.health_cases','select') then raise exception 'Private cases readable';end if;
end $$;
reset role;
-- Disappearing source never establishes success. A new provider receipt
-- for a different claim is insufficient without an exact linked resend.
update rr_lease_private.pickup_mail_packets set status='accepted',changed_at=clock_timestamp() where id='00000000-0000-4000-8000-000000000040';
delete from rr_lease_private.pod_mail_outbox;
insert into rr_lease_private.company_resend_invoice_receipts values
 ('00000000-0000-4000-8000-000000000051','00000000-0000-4000-8000-000000000030','delivered',clock_timestamp(),clock_timestamp());
set local role authenticated;
do $$declare s jsonb;begin
  perform public.rr_company_health_refresh();s:=public.rr_company_health_status();
  if s->>'verifiedRecoveries'<>'1' or s->>'openCount'<>'2' then raise exception 'Incorrect recovery %',s;end if;
  if not exists(select 1 from jsonb_array_elements(s->'issues') i where i->>'module'='pod_mail' and i->>'sourceNotRechecked'='true') then raise exception 'Missing evidence incorrectly closed';end if;
end $$;
reset role;
insert into rr_lease_private.company_invoice_resend_drafts values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000051','00000000-0000-4000-8000-000000000050','sent');
insert into public.rr_lease_factoring values
 ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000051','sent');
set local role authenticated;
do $$declare s jsonb;begin
  perform public.rr_company_health_refresh();perform public.rr_company_health_refresh();s:=public.rr_company_health_status();
  if s->>'verifiedRecoveries'<>'2' or s->>'openCount'<>'1' then raise exception 'Linked resend learning or dedup failed %',s;end if;
end $$;
reset role;
-- Same evidence can have another incident episode; the prior recovery stays.
update rr_lease_private.pickup_mail_packets set status='review',changed_at=clock_timestamp() where id='00000000-0000-4000-8000-000000000040';
set local role authenticated;
do $$declare s jsonb;begin
  perform public.rr_company_health_refresh();s:=public.rr_company_health_status();
  if s->>'verifiedRecoveries'<>'2' or s->>'openCount'<>'2' then raise exception 'Reopen lost recovery';end if;
  if not exists(select 1 from jsonb_array_elements(s->'issues') i where i->>'module'='pickup_mail' and i->>'previousRecoveries'='1') then raise exception 'Prior verified experience not reused';end if;
end $$;
reset role;
-- Optional feature not installed: the rest of health still works.
drop table rr_dispatch_private.broker_driver_requirements;
set local role authenticated;
do $$begin
  if not public.rr_company_health_refresh() then raise exception 'Missing optional driver notice table blocked monitoring';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
set local role authenticated;
do $$declare s jsonb;begin
  s:=public.rr_company_health_status();
  if s->>'openCount'<>'0' or s->>'verifiedRecoveries'<>'0' then raise exception 'Other owner saw private incident memory';end if;
end $$;
reset role;
rollback;
