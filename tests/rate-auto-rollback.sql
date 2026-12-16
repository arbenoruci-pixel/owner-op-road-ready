-- Run as migration owner in a transaction. No outbound calls; no test rows survive.
begin;
do $test$
declare
  own uuid:=rr_dispatch_private.broker_watch_owner();
  test_lease uuid; file_ uuid; active_driver text; code text;
  sample bytea; hash_ text; msg text; claimed jsonb; result_ jsonb; expected text; actual text;
  doc_id uuid; idx integer; answer boolean; original_source rr_dispatch_private.rate_mail_files;
  original_message rr_dispatch_private.rate_mail_messages;
  driver_id uuid;
begin
  if own is null then raise exception 'No owner'; end if;
  perform 1 from rr_dispatch_private.broker_watch_state where owner_id=own
    and coalesce(lease_until<clock_timestamp(),true) for update nowait;
  if not found then raise exception 'Active sync; try later'; end if;
  select id,driver_name into strict driver_id,active_driver from public.rr_lease_operators
    where carrier_user_id=own and workspace_kind='carrier' and company_archived_at is null;
  if public.rr_rate_auto_claim(gen_random_uuid()) is not null then raise exception 'Authorized without lease'; end if;
  for idx in 1..6 loop
    test_lease:=gen_random_uuid(); file_:=gen_random_uuid(); msg:='qa-'||file_::text;
    update rr_dispatch_private.broker_watch_state set lease_id=test_lease,lease_until=clock_timestamp()+interval '3 minutes' where owner_id=own;
    sample:=convert_to(E'%PDF-1.7\n'||file_::text||E'\n%%EOF\n','UTF8');
    hash_:=encode(sha256(sample),'hex');
    if idx<>3 then code:='QA-'||left(file_::text,12);end if;
    insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode,scanned_at)
      values(own,msg,case when idx=4 then 'Revised rate confirmation' else 'Rate confirmation' end,
        'tenders@example.test',clock_timestamp(),'strong',clock_timestamp()) returning * into original_message;
    insert into rr_dispatch_private.rate_mail_files(id,owner_id,message_id,attachment_id,name,byte_size,sha256)
      values(file_,own,msg,'attachment','rate.pdf',length(sample),hash_) returning * into original_source;
    insert into rr_dispatch_private.rate_mail_preflight(file_id,owner_id,status)
      values(file_,own,'ready_for_reader');
    claimed:=public.rr_rate_auto_claim(test_lease);
    if claimed->>'id' is distinct from file_::text or claimed->>'sha256' is distinct from hash_
       then raise exception 'Missing or different pending file'; end if;
    if public.rr_rate_auto_claim(test_lease) is not null then raise exception 'Claim replay';end if;
    if public.rr_rate_mail_ai_consume(claimed->>'ticket',repeat('a',64)) then raise exception 'Wrong digest'; end if;
    if public.rr_rate_mail_ai_consume(claimed->>'ticket',hash_) is not true then raise exception 'Ticket failed'; end if;
    if public.rr_rate_mail_ai_consume(claimed->>'ticket',hash_) then raise exception 'Reused ticket'; end if;
    result_:=jsonb_build_object('loadNumber',code,'broker','Example Logistics','driverName',case when idx=1 then 'First' else active_driver end,
      'brokerEmail',case when idx=5 then 'example@different.invalid' else 'dispatch@example.test' end,
      'carrier','Narta Express LLC','mc','871792','sha256',hash_,'fields',
      '{"gross_cents":260005,"pickup_address":"1 Main St, Newark, NJ 07101","delivery_address":"2 Main St, Milford, CT 06460",
        "pickup_at":"2026-12-16T16:30:00Z","pickup_timezone":"America/New_York","delivery_at":"2026-12-17T22:30:00Z","delivery_timezone":"America/New_York",
        "steps":[{"kind":"pickup","title":"Pickup 1","detail":"Count","address":"1 Main St, Newark, NJ 07101","at":"2026-12-16T16:30:00Z","zone":"America/New_York"},
          {"kind":"delivery","title":"Delivery 1","detail":"Check stops","address":"2 Main St, Milford, CT 06460","at":"2026-12-17T22:30:00Z","zone":"America/New_York"},
          {"title":"Broker contact","detail":"dispatch@example.test","brokerEmail":"dispatch@example.test"}],
        "broker_rules":{"tracking":"Keep on"},"accessorials":{"detention":true,"layover":false,"lumper":false}}'::jsonb);
    answer:=public.rr_rate_auto_result(test_lease,file_,claimed->>'ticket',result_,
      case when idx=6 then 'AAAA' else encode(sample,'base64') end,null);
    if answer is not true then raise exception 'No result %',idx; end if;
    select coalesce(reason,state) into actual from rr_dispatch_private.rate_auto where file_id=file_;
    expected:=case idx when 1 then 'driver_unclear' when 2 then 'assigned' when 3 then 'existing_load'
       when 4 then 'revised_or_cancelled' when 5 then 'broker_contact' else 'rate_review_assignment' end;
    if actual is distinct from expected then
      if idx=2 and actual='rate_review_assignment' then
        -- Surface the underlying DB error in this rollback-only test.
        perform rr_dispatch_private.file_auto_rate(original_source,original_message,driver_id,result_,encode(sample,'base64'));
      end if;
      raise exception 'Test % expected %, received %', idx,expected,actual;
    end if;
    if public.rr_rate_auto_result(test_lease,file_,claimed->>'ticket',result_,encode(sample,'base64'),null) then raise exception 'Replay accepted'; end if;
    if idx=2 and not exists(select 1 from public.rr_lease_loads l join public.rr_lease_documents d on d.load_id=l.id
       join public.rr_lease_mail_events e on e.document_id=d.id join rr_dispatch_private.rate_mail_files f on f.filed_document_id=d.id
       where f.id=file_ and l.operator_id=driver_id and l.status='assigned' and l.gross_cents=260005
       and d.sha256=hash_ and d.is_ready and d.operator_visible and e.source_kind='email' and not e.verified_for_billing)
       then raise exception 'Missing verified original'; end if;
  end loop;
end $test$;
rollback;
