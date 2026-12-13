begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
do $$
declare owner_ uuid:='00000000-0000-4000-8000-000000000001'; lid uuid:='00000000-0000-4000-8000-000000000030';
  ticket text; lease uuid; job jsonb; candidates jsonb; files jsonb; fid uuid; doc uuid:=gen_random_uuid(); h text:=repeat('c',64);
begin
  update public.rr_lease_loads set status='delivered' where id=lid;
  if rr_dispatch_private.broker_watch_delay(owner_,clock_timestamp())<>interval '60 minutes' then raise exception 'Idle rate mail scan interval wrong';end if;
  perform rr_dispatch_private.wake_broker_watch();
  select body->>'ticket' into ticket from net.requests order by ctid desc limit 1;
  job:=public.rr_broker_watch_claim(ticket);
  if jsonb_array_length(job->'loads')<>0 or job->>'rateFrom' is null then raise exception 'Idle rate intake not scheduled';end if;
  lease:=(job->>'lease')::uuid;
  candidates:=jsonb_build_array(jsonb_build_object('messageId','candidate','subject','Load Tender for 123456','sender','dispatch@broker.example','receivedAt',clock_timestamp(),'mode','strong'));
  if public.rr_rate_mail_discover(lease,candidates) is not true or public.rr_rate_mail_discover(lease,candidates) is not true then raise exception 'Discovery failed';end if;
  if jsonb_array_length(public.rr_rate_mail_pending(lease))<>1 then raise exception 'Duplicate mail candidate';end if;
  files:=jsonb_build_array(jsonb_build_object('attachmentId','original','name','Rate Confirmation.pdf','size',100));
  if public.rr_rate_mail_record_files(lease,'candidate',files,null) is not true then raise exception 'PDF queue not populated';end if;
  select id into fid from rr_dispatch_private.rate_mail_files where message_id='candidate';
  if public.rr_rate_mail_file_context('00000000-0000-4000-8000-000000000002',fid) is not null then raise exception 'Foreign owner file leaked';end if;
  if has_function_privilege('authenticated','public.rr_rate_mail_file_context(uuid,uuid)','execute') then raise exception 'Privileged file locator exposed';end if;
  if public.rr_rate_mail_digest(owner_,fid,h)->>'status'<>'pending' then raise exception 'New file lost';end if;
  if public.rr_rate_mail_digest(owner_,fid,repeat('d',64)) is not null then raise exception 'Original checksum changed';end if;
  insert into public.rr_lease_documents(id,load_id,kind,is_ready,sha256) values(doc,lid,'ratecon',true,h);
  if public.rr_rate_mail_digest(owner_,fid,h)->>'status'<>'filed' then raise exception 'Already filed PDF not detected';end if;
end $$;
set local role authenticated;
do $$ begin
  if jsonb_array_length(public.rr_company_rate_mail_inbox()->'files')<>0 then raise exception 'Filed original still in pending inbox';end if;
end $$;
reset role;
rollback;
