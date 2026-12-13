begin;
do $$begin
  if has_function_privilege('anon','public.rr_company_broker_memo_inbox()','EXECUTE') or
    has_function_privilege('anon','public.rr_company_broker_memo_archive(jsonb,boolean)','EXECUTE') or
    has_table_privilege('authenticated','rr_dispatch_private.broker_memo_archive','SELECT') then raise exception 'Memo privileges unsafe';end if;
end$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare current_ jsonb; item_ jsonb; selection_ jsonb;
begin
  current_:=public.rr_company_broker_memo_inbox();
  if jsonb_array_length(current_)<>2 then raise exception 'Evidence scope or dedup invalid';end if;
  select x into item_ from jsonb_array_elements(current_) x where x->>'messageId'='m2';
  if item_->>'loadStatus'<>'assigned' or item_->>'archived'<>'false' then raise exception 'Active source invalid';end if;
  selection_:=jsonb_build_array(jsonb_build_object('memoId',item_->>'memoId','loadId',item_->>'loadId','messageId','m2'));
  if public.rr_company_broker_memo_archive(jsonb_build_array(selection_->0,selection_->0),true) then raise exception 'Duplicate selection accepted';end if;
  if not public.rr_company_broker_memo_archive(selection_,true) then raise exception 'Archive failed';end if;
  if not exists(select from jsonb_array_elements(public.rr_company_broker_memo_inbox()) x where x->>'messageId'='m2' and x->>'archived'='true') then raise exception 'Archive not durable';end if;
  if not public.rr_company_broker_memo_archive(selection_,false) then raise exception 'Restore failed';end if;
  if not exists(select from jsonb_array_elements(public.rr_company_broker_memo_inbox()) x where x->>'messageId'='m2' and x->>'archived'='false') then raise exception 'Restore not durable';end if;
  if not public.rr_company_broker_memo_archive(selection_,true) then raise exception 'Rearchive failed';end if;
end$$;
reset role;
insert into rr_dispatch_private.fixture_evidence values ('00000000-0000-4000-8000-000000000001','{"loadId":"00000000-0000-4000-8000-000000000020","messageId":"m5","quote":"Send the BOL","category":"loaded_documents","receivedAt":"2026-12-13T12:00:00Z"}');
set local role authenticated;
do $$declare item_ jsonb;
begin
  select x into item_ from jsonb_array_elements(public.rr_company_broker_memo_inbox()) x where x->>'messageId'='m5';
  if item_->>'archived'<>'false' then raise exception 'New evidence hidden by earlier archive';end if;
  if public.rr_company_broker_memo_archive(jsonb_build_array(jsonb_build_object('memoId',item_->>'memoId','loadId',item_->>'loadId','messageId','m2')),true) then raise exception 'Stale archive allowed';end if;
end$$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
  begin perform public.rr_company_broker_memo_inbox();raise exception 'Driver read allowed';exception when insufficient_privilege then null;end;
  begin perform public.rr_company_broker_memo_archive('[]',true);raise exception 'Driver write allowed';exception when insufficient_privilege then null;end;
end$$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
set local role authenticated;
do $$begin
  if jsonb_array_length(public.rr_company_broker_memo_inbox())<>1 or public.rr_company_broker_memo_inbox()->0->>'messageId'<>'m4' then raise exception 'Company scope leaked';end if;
end$$;
reset role;
do $$begin
  if (select count(*) from rr_dispatch_private.fixture_evidence)<>5 then raise exception 'Original email evidence altered';end if;
end$$;
rollback;
