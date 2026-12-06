begin;

-- A reversible roster archive. The operator, login, historical documents,
-- financial records and existing access policies stay in place.
alter table public.rr_lease_operators add column company_archived_at timestamptz,
  add constraint rr_lease_archive_leased_only check (company_archived_at is null or workspace_kind='leased');

-- Only change the active-list predicates, before pagination. Keep all existing
-- invitation, company access, invoice evidence and review rules intact.
do $archive$
declare
  item record;
  fn regprocedure;
  body text;
  definition text;
  revised text;
begin
  for item in select * from (values
    ('public.rr_company_office_operators()', '1401a960cacc2550c30bae0b358913f2',
      'where rr_lease_private.company_access', 'where o.company_archived_at is null and rr_lease_private.company_access', 1),
    ('public.rr_lease_open_driver_workspace()', '90708d01a858ad65350db27583d3064d',
      'where auth.uid() in', 'where o.company_archived_at is null and auth.uid() in', 1),
    ('public.rr_lease_step3_worklist()', 'ca401776507042821d058dc9942f2af1',
      'where o.carrier_user_id=company_owner and', 'where o.company_archived_at is null and o.carrier_user_id=company_owner and', 4),
    ('public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)', '7197112019d2c4de1ec0aa18fba99381',
      'on o.id=l.operator_id and rr_lease_private.company_access', 'on o.id=l.operator_id and o.company_archived_at is null and rr_lease_private.company_access', 1),
    ('public.rr_lease_step2b_owner_inbox(integer,timestamp with time zone)', '61878f2143d0a06f44e5910848545862',
      'where r.carrier_user_id=company_owner and', 'where not exists (select from public.rr_lease_operators ao where ao.id=a.operator_id and ao.company_archived_at is not null) and r.carrier_user_id=company_owner and', 1)
  ) as edits(signature,digest,old_fragment,new_fragment,occurrences) loop
    fn:=item.signature::regprocedure;
    select p.prosrc,pg_get_functiondef(p.oid) into strict body,definition from pg_proc p where p.oid=fn;
    if md5(body)<>item.digest or (length(body)-length(replace(body,item.old_fragment,'')))<>length(item.old_fragment)*item.occurrences then
      raise exception 'Unexpected company list definition for %',fn;
    end if;
    revised:=replace(body,item.old_fragment,item.new_fragment);
    if fn='public.rr_lease_step2b_owner_inbox(integer,timestamp with time zone)'::regprocedure then
      revised:=replace(revised,'where e.carrier_user_id=company_owner and',
        'where not exists (select from public.rr_lease_operators ao where ao.id=l.operator_id and ao.company_archived_at is not null) and e.carrier_user_id=company_owner and');
      if position('ao.id=l.operator_id' in revised)=0 then raise exception 'Phone review predicate missing'; end if;
    end if;
    execute replace(definition,body,revised);
  end loop;
end $archive$;

notify pgrst, 'reload schema';
commit;
