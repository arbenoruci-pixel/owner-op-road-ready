begin;
insert into rr_dispatch_private.test_leases values('00000000-0000-4000-8000-000000000300','00000000-0000-4000-8000-000000000001',now()+interval '10 minutes');
insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,load_type,status,updated_at,gross_cents,steps)
values ('00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000010','URGENT-101','Broker A','FREIGHT','assigned',now(),200000,
 jsonb_build_array(jsonb_build_object('key','pick-1','kind','pickup','at',now()+interval '10 minutes')));
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$begin
 if public.rr_company_ops_office_status()->>'enabled'<>'false' then raise exception 'Office alerts default on';end if;
 if not public.rr_company_ops_office_set(true) then raise exception 'Owner consent failed';end if;
 if has_function_privilege('authenticated','public.rr_ops_office_claim(uuid)','execute') then raise exception 'Client can claim mail';end if;
end $$;
reset role;
do $$declare lease uuid:='00000000-0000-4000-8000-000000000300'; owner uuid:='00000000-0000-4000-8000-000000000001'; j jsonb;begin
 if not rr_ai_private.ops_scan(owner) then raise exception 'Shadow scan failed';end if;
 j:=public.rr_ops_office_claim(lease);
 if j is null or j->>'recipient'<>'nartaexpress@hotmail.com' or j->>'kind'<>'urgent' or not exists(select 1 from jsonb_array_elements(j->'cases') c where c->>'ruleCode'='appointment_review') then raise exception 'Urgent review missing';end if;
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Duplicate claim';end if;
 if not public.rr_ops_office_finish(lease,(j->>'id')::uuid,'unknown',null) then raise exception 'Uncertain outcome not recorded';end if;
 update rr_ai_private.ops_office_notices set claimed_at=now()-interval '1 hour';
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Uncertain notice was retried';end if;
 if exists(select 1 from public.rr_lease_documents) or exists(select 1 from public.rr_lease_audit_events) then raise exception 'Business records mutated';end if;
 -- Fresh snapshot eligibility cannot reuse stale, rejected, future, cancelled
 -- or former-assignment case records as authority for a new office notice.
 insert into public.rr_lease_loads(id,operator_id,load_number,load_type,status,updated_at,steps)
 values('00000000-0000-4000-8000-000000000302','00000000-0000-4000-8000-000000000010','URGENT-102','FREIGHT','assigned',now(),
  jsonb_build_array(jsonb_build_object('key','pick-2','kind','pickup','at',now()+interval '10 minutes')));
 insert into public.rr_lease_documents(id,load_id,kind) values('00000000-0000-4000-8000-000000000303','00000000-0000-4000-8000-000000000302','ratecon');
 perform rr_ai_private.ops_scan(owner);
 update rr_ai_private.ops_cases set last_seen=now()-interval '1 hour' where load_id='00000000-0000-4000-8000-000000000302';
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Stale case notified';end if;
 perform rr_ai_private.ops_scan(owner);
 insert into rr_ai_private.ops_rule_reviews(owner_id,rule_code,rule_version,decision) values(owner,'appointment_review','ops-v1','rejected');
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Rejected rule notified';end if;
 delete from rr_ai_private.ops_rule_reviews where owner_id=owner and rule_code='appointment_review';
 update public.rr_lease_loads set steps=jsonb_build_array(jsonb_build_object('key','pick-2','kind','pickup','at',now()+interval '1 day')) where id='00000000-0000-4000-8000-000000000302';
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Future appointment reused previous urgent case';end if;
 update public.rr_lease_loads set steps=jsonb_build_array(jsonb_build_object('key','pick-2','kind','pickup','at',now()+interval '10 minutes')),cancelled_at=now() where id='00000000-0000-4000-8000-000000000302';
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Cancelled load notified';end if;
 update public.rr_lease_loads set cancelled_at=null where id='00000000-0000-4000-8000-000000000302';
 update public.rr_lease_operators set arrival_driver_changed_at=clock_timestamp() where id='00000000-0000-4000-8000-000000000010';
 if public.rr_ops_office_claim(lease) is not null then raise exception 'Prior assignment case reused for a new notice';end if;

end $$;
set local role authenticated;
do $$begin
 if public.rr_company_ops_office_status()->'recent'->0->>'status'<>'unknown' then raise exception 'Unknown status not disclosed';end if;
 if not public.rr_company_ops_office_set(false) then raise exception 'Off switch failed';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
 if public.rr_company_ops_office_set(true) is not false or jsonb_array_length(public.rr_company_ops_office_status()->'recent')<>0 then raise exception 'Other owner access';end if;
end $$;
reset role;
rollback;
