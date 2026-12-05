begin;
set local lock_timeout='5s';

-- Decisions remain idempotent by carrier, original evidence and entity. New
-- decisions record the actual signed-in reviewer even when a manager acts.
alter table rr_lease_private.step3_decisions add column decided_by uuid references auth.users(id);
alter table rr_lease_private.step3_decisions alter column decided_by set default auth.uid();
alter table rr_lease_private.step2c_assignment_execution add column executed_by uuid references auth.users(id);
alter table rr_lease_private.step2c_assignment_execution alter column executed_by set default auth.uid();
alter table rr_lease_private.step2b_pod_decisions add column decided_by uuid references auth.users(id);
alter table rr_lease_private.step2b_pod_decisions alter column decided_by set default auth.uid();
alter table rr_lease_private.step2b_assignment_drafts add column proposed_by uuid references auth.users(id);
alter table rr_lease_private.step2b_assignment_drafts alter column proposed_by set default auth.uid();

-- A manager's verified POD stays billable after that manager leaves the team.
-- Only the original approval transaction may create its provenance record.
create table rr_lease_private.delegated_pod_approvals (
  document_id uuid primary key references public.rr_lease_documents(id),
  carrier_user_id uuid not null references auth.users(id),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null,
  check (carrier_user_id <> approved_by)
);
alter table rr_lease_private.delegated_pod_approvals enable row level security;
revoke all on rr_lease_private.delegated_pod_approvals from public,anon,authenticated,service_role;
-- Existing server-side ledger projection invokes the eligibility function as service_role.
grant select on rr_lease_private.delegated_pod_approvals to service_role;

-- The original source, timestamp, amount and identity checks continue to apply.
-- A change to the verifier must pass the live membership check in the row
-- trigger below. Already verified rows keep their authenticated provenance.
do $$
declare old_check name; old_definition text;
begin
  select conname,pg_get_constraintdef(oid) into strict old_check,old_definition
  from pg_constraint where conrelid='public.rr_lease_amazon_import_rows'::regclass and contype='c'
    and pg_get_constraintdef(oid) like '%verified_by = carrier_user_id%';
  execute format('alter table public.rr_lease_amazon_import_rows drop constraint %I, add constraint %I %s',
    old_check,old_check,replace(old_definition,'verified_by = carrier_user_id','verified_by IS NOT NULL'));
end $$;

-- Adapt only these named, version-checked routines. This preserves the source
-- proof, immutable settlement and original-file checks in the existing bodies.
do $migration$
declare item record; arg text; new_body text; old_body text; fn regprocedure; definition text;
begin
  for item in select * from (values
    ('public.rr_lease_step2c_report_review(integer)','b9729547b3f522af6a19674ea8d1e605'),
    ('public.rr_lease_step2c_assign_execute(text,text,uuid,uuid,text,text,jsonb,text,text,uuid,bigint,text,text)','5963ba742f015279650bac21c6dbe832'),
    ('public.rr_lease_step3_verify_ratecon(uuid,jsonb,uuid,text)','897d14930a10355646b972f347b1b425'),
    ('public.rr_lease_step3_assign_amazon(uuid,uuid,text)','6d0ea47142357759be87a7b726624006'),
    ('public.rr_lease_step3_finalize(uuid,date,text)','f64f6b048c71aa5a2a35b4946b849d82'),
    ('public.rr_lease_step3_post_components(uuid,jsonb,text)','ce482084140051ebbd6dea9e22c81683'),
    ('public.rr_lease_step3_approve_expense(uuid,text)','7067baac8dc84574d3dd7b8a68c41922'),
    ('public.rr_lease_step3_review_firstline(uuid,text,uuid,text)','1c4721769f91ae84d8347873e7ba18ae'),
    ('public.rr_lease_step3_cost_review(uuid,text,text,text)','859ab9c41407fc256e415f8cbf7d1af5'),
    ('public.rr_lease_step3_issue(uuid,text)','91b5231afcbbf8e7d6aa15f4228905e3'),
    ('public.rr_lease_step3_pod_status(uuid)','18a58a316cd957bbc8228348ec2c052a'),
    ('public.rr_lease_step3_worklist()','5ccd596c57d919f69a99161b59a0b4a1'),
    ('public.rr_lease_step3_company_summary(date)','7d26336ec6164ced6a0ff2e76c5b2529'),
    ('public.rr_lease_step3_verify_attachment(uuid,boolean,text)','374e02a0a03e1375d476513ff1aff0c6'),
    ('public.rr_lease_step3_intake_original(text,text)','d1a9ab9cb3f7baec8a0ce95afe24253e'),
    ('public.rr_lease_step3_firstline_proofs()','ba47ecfdb87bafd4c7b57f6dd6f48e37'),
    ('public.rr_lease_step3_match_firstline(uuid,uuid,text)','e2a1741e6d049f20320ccc8f12b56381'),
    ('public.rr_lease_step3_apply_weekly_cost(uuid,text,text)','da27c1ae6373821089ee2b46891ea859'),
    ('public.rr_lease_step3_approve_tonu(uuid,uuid,bigint,timestamp with time zone,text)','4ada3686afb21e13bfbe3f3b4dafdb8b'),
    ('public.rr_lease_step2b_assign_draft(text,text,uuid,uuid,text,text,jsonb)','ecf0e9ff35defedfcf501881b9447374'),
    ('public.rr_lease_step2b_review_pod(uuid,boolean,boolean,text)','f426817aaf406c70e01cb9e9112dab83'),
    ('public.rr_lease_step2b_owner_inbox(integer,timestamp with time zone)','31780942505a72bcbcd13448304c2563'),
    ('public.rr_lease_approve_driver_pod(uuid,text)','6959066b1e22e1d7471e5020c931e911'),
    ('public.rr_lease_reject_driver_pod(uuid,text)','ab51e0a3c2ec593f3e3a7d9182e7d98a'),
    ('rr_lease_private.phase1_amazon_guard()','efc1d932bd015ee4598a9b19bd51d393'),
    ('rr_lease_private.phase1_driver_pod_event_guard()','cd2e9d852153953106295ed9e726e758'),
    ('rr_lease_private.step2a_pod_rejection_guard()','c5f1c093ead4a026b74f517595b02880'),
    ('rr_lease_private.step2a_final_pod_guard()','d9a859999445d89a690d485006e56aff'),
    ('rr_lease_private.phase1_load_eligible(uuid)','fe31ce9f118b53eaaca774aedda1c9c2'),
    ('rr_lease_private.phase1_ledger_guard()','e385497f769634ec9ec72a19ad1f037d')
  ) as expected(signature,body_hash) loop
    fn:=item.signature::regprocedure;
    select p.prosrc,pg_get_functiondef(p.oid) into strict old_body,definition from pg_proc p where p.oid=fn;
    if md5(old_body)<>item.body_hash then raise exception 'Unexpected routine version: %',fn; end if;
    new_body:=old_body;
    if old_body like '%declare actor uuid:=auth.uid();%' or old_body like '%declare v_actor uuid:=auth.uid();%' then
      arg:=case when old_body like '%declare v_actor uuid:=auth.uid();%' then 'v_actor' else 'actor' end;
      new_body:=replace(new_body,format('declare %s uuid:=auth.uid();',arg),
        format('declare %s uuid:=auth.uid(); company_owner uuid:=rr_lease_private.company_owner_for_actor(auth.uid());',arg));
      new_body:=replace(new_body,'carrier_user_id='||arg,'carrier_user_id=company_owner');
      new_body:=replace(new_body,'o.carrier_user_id is distinct from '||arg,
        'o.carrier_user_id is distinct from company_owner');
      new_body:=replace(new_body,'step2c_lock_carrier('||arg||')','step2c_lock_carrier(company_owner)');
      new_body:=replace(new_body,'step3_decide('||arg||',','step3_decide(company_owner,');
      new_body:=replace(new_body,'values(actor,l.id,d.id,src.source_ref','values(company_owner,l.id,d.id,src.source_ref');
      new_body:=replace(new_body,'values(actor,r.source_ref,r.attachment_ref','values(company_owner,r.source_ref,r.attachment_ref');
      new_body:=replace(new_body,$old$actor::text||':'||$old$,$new$company_owner::text||':'||$new$);
      new_body:=replace(new_body,'values(v_actor,r.source_ref,r.attachment_ref','values(company_owner,r.source_ref,r.attachment_ref');
      new_body:=replace(new_body,'values(d.id,v_actor,v_decision','values(d.id,company_owner,v_decision');
      new_body:=replace(new_body,'Owner reviewed archived original: ','Office reviewed archived original: ');
    end if;

    case split_part(split_part(item.signature,'(',1),'.',2)
    when 'rr_lease_step3_pod_status' then
      new_body:=replace(new_body,'auth.uid() in(o.carrier_user_id,o.driver_user_id)',
        '(rr_lease_private.company_access(o.carrier_user_id,auth.uid()) or o.driver_user_id=auth.uid())');
    when 'phase1_amazon_guard' then
      new_body:=replace(new_body,'begin', $replacement$begin
 if new.verified_at is not null and (tg_op='INSERT' or
      row(new.verified_by,new.verified_at,new.carrier_user_id) is distinct from row(old.verified_by,old.verified_at,old.carrier_user_id)) and
    new.verified_by is distinct from new.carrier_user_id and
    (new.verified_by is distinct from auth.uid() or not coalesce(rr_lease_private.company_access(new.carrier_user_id,auth.uid()),false)) then
    raise exception 'Authenticated company verifier required' using errcode='42501';
 end if;$replacement$);
    when 'phase1_driver_pod_event_guard' then
      new_body:=replace(new_body,'actor is distinct from d.carrier_user_id','not coalesce(rr_lease_private.company_access(d.carrier_user_id,actor),false)');
      new_body:=replace(new_body,'if d.status not in', $replacement$if new.verified_for_billing and (tg_op='INSERT' or not old.verified_for_billing) and actor<>d.carrier_user_id then
    insert into rr_lease_private.delegated_pod_approvals(document_id,carrier_user_id,approved_by,approved_at)
      values(new.document_id,d.carrier_user_id,actor,new.approved_at);
 end if;
 if d.status not in$replacement$);
    when 'step2a_pod_rejection_guard' then
      new_body:=replace(new_body,'auth.uid() is distinct from owner_id or new.rejected_by is distinct from owner_id',
        'not coalesce(rr_lease_private.company_access(owner_id,auth.uid()),false) or new.rejected_by is distinct from auth.uid()');
    when 'step2a_final_pod_guard' then
      new_body:=replace(new_body,'candidate.approved_by is distinct from owner_id',
        '(candidate.approved_by is distinct from owner_id and not exists (select 1 from rr_lease_private.delegated_pod_approvals a where a.document_id=candidate.document_id and a.carrier_user_id=owner_id and a.approved_by=candidate.approved_by and a.approved_at=candidate.approved_at))');
      new_body:=replace(new_body,'auth.uid() is distinct from owner_id',
        'not coalesce(rr_lease_private.company_access(owner_id,auth.uid()),false)');
    when 'phase1_load_eligible' then
      new_body:=replace(new_body,'m.approved_by=o.carrier_user_id',
        '(m.approved_by=o.carrier_user_id or exists (select 1 from rr_lease_private.delegated_pod_approvals a where a.document_id=m.document_id and a.carrier_user_id=o.carrier_user_id and a.approved_by=m.approved_by and a.approved_at=m.approved_at))');
    when 'phase1_ledger_guard' then
      new_body:=replace(new_body,'if new.approved_by<>o then',
        'if new.approved_by<>o and (tg_op=''INSERT'' or new.approved_by is distinct from old.approved_by) and (new.approved_by is distinct from auth.uid() or not coalesce(rr_lease_private.company_access(o,auth.uid()),false)) then');
    else null;
    end case;
    if new_body=old_body then raise exception 'No finance delegation applied to %',fn; end if;
    execute replace(definition,old_body,new_body);
  end loop;
end $migration$;

commit;
