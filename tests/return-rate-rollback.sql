-- Run as the migration owner. Synthetic, transaction-local records only.
begin;
do $test$
declare
 own uuid:=rr_dispatch_private.broker_watch_owner(); oper uuid; who text;
 num text:=(1000000000+floor(random()*8000000000)::bigint)::text;
 em constant text:='do-not-reply@intxlog.io';
 k uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); test_lease uuid:=gen_random_uuid();
 t text:=encode(extensions.gen_random_bytes(32),'hex'); res jsonb; chosen uuid;
 pdf bytea; raw text; sha text; before_steps jsonb; key_ text;
 m rr_dispatch_private.rate_mail_messages; f rr_dispatch_private.rate_mail_files;
 sheet rr_dispatch_private.rate_mail_files; saved public.rr_lease_loads;
begin
 perform 1 from rr_dispatch_private.broker_watch_state where owner_id=own
   and coalesce(lease_until<clock_timestamp(),true) for update nowait;
 if not found then raise exception 'Active sync. Retry later';end if;
 select id,driver_name into strict oper,who from public.rr_lease_operators
   where carrier_user_id=own and workspace_kind='carrier' and company_archived_at is null;
 before_steps:='[{"kind":"pickup","title":"Pickup 1","detail":"Count","address":"1 Main Street, Newark, NJ 07101","at":"2026-12-16T16:30:00Z","zone":"America/New_York"},
 {"kind":"delivery","title":"Delivery 1","detail":"Check","address":"2 Main St, Milford, CT 06460","at":"2026-12-16T22:30:00Z","zone":"America/New_York"},
 {"kind":"delivery","title":"Delivery 2","detail":"Check","address":"3 Main St, Milford, CT 06460","at":"2026-12-17T22:30:00Z","zone":"America/New_York"}]';
 insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,gross_cents,pickup_address,delivery_address,steps,broker_rules)
 values(k,oper,'Integrity Express Logistics',num,'assigned',240000,before_steps#>>'{0,address}',before_steps#>>'{2,address}',
 before_steps,'{"brokerEmail":"qa@intxlog.com"}') returning * into saved;
 select x->>'key' into strict key_ from rr_lease_private.route_stops(saved) x where x->>'kind'='delivery' and x->>'number'='2';
 pdf:=convert_to(E'%PDF-1.7\n'||k::text||E'\n%%EOF\n','UTF8');
 sha:=encode(sha256(pdf),'hex');
 insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_path,is_current,is_ready,operator_visible,created_at)
 values(d,k,'ratecon','Carrier_RateCon_PO_'||num||'.pdf','application/pdf',length(pdf),sha,oper::text||'/'||k::text||'/'||d::text,true,true,true,now()-interval '1 day');
 insert into rr_lease_private.document_chunks values(d,0,pdf);
 insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,sender_email,sha256,verified_for_billing,evidence)
 values(own,k,d,d::text,'email',em,sha,false,'Synthetic original');
 insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode,scanned_at)
 values(own,d::text,'IEL PO '||num||' - Rate Confirmation Signed',em,now()-interval '1 day','strong',now());
 insert into rr_dispatch_private.rate_mail_files(owner_id,message_id,attachment_id,name,byte_size,sha256,filed_document_id)
 values(own,d::text,'orig','Carrier_RateCon_PO_'||num||'.pdf',length(pdf),sha,d);
 insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode,scanned_at)
 values(own,k::text,'IEL PO '||num||' - Revised Rate Confirmation Signed',em,now(),'strong',now()) returning * into m;
 pdf:=convert_to(E'%PDF-1.7\n'||d::text||E'\n%%EOF\n','UTF8');
 raw:=encode(pdf,'base64');sha:=encode(sha256(pdf),'hex');
 insert into rr_dispatch_private.rate_mail_files(owner_id,message_id,attachment_id,name,byte_size,sha256)
 values(own,k::text,'rev','Carrier_RateCon_PO_'||num||'-2.pdf',length(pdf)+300,sha) returning * into f;
 insert into rr_dispatch_private.rate_mail_files(owner_id,message_id,attachment_id,name,byte_size)
 values(own,k::text,'info','Carrier Info Sheet PO '||num||'.pdf',1200) returning * into sheet;
 if not rr_dispatch_private.iel_paired_driver_sheet(sheet) or rr_dispatch_private.iel_paired_driver_sheet(f)
   then raise exception 'Companion mismatch';end if;
 insert into rr_dispatch_private.rate_mail_preflight(file_id,owner_id,status) values(f.id,own,'ready_for_reader');
 res:=jsonb_build_object('loadNumber',num,'carrier','Narta Express LLC','mc','871792','driverName',upper(split_part(who,' ',1)),
   'broker','Integrity Express Logistics','brokerEmail','qa@intxlog.com','sha256',sha,'revision',true,
   'layoverEvidence',jsonb_build_object('flatCents',240000,'layoverCents',20000,'offsetPairs',1),
   'fields',jsonb_build_object('gross_cents',260000,'steps',jsonb_set(before_steps,'{0,address}','"1 MAIN ST NEWARK NJ 07101"')));
 insert into rr_lease_private.delivery_lumper_reports(load_id,stop_key,actor,payer,amount_cents) values(k,key_,own,'broker',0);
 if rr_dispatch_private.file_return_layover(f,m,res,raw) is not null then raise exception 'Applied without a return';end if;
 insert into rr_lease_private.product_returns(load_id,operator_id,owner_id,actor,request_id,load_number,broker,stop_key,note,expected,state,due_at)
 values(k,oper,own,own,gen_random_uuid(),num,saved.broker_name,key_,'Return pending',0,'review','infinity');
 if rr_dispatch_private.file_return_layover(f,m,jsonb_set(res,'{driverName}','"Different Person"'),raw) is not null
 or rr_dispatch_private.file_return_layover(f,m,jsonb_set(res,'{fields,steps,1,address}','"Changed stop"'),raw) is not null
 or rr_dispatch_private.file_return_layover(f,m,jsonb_set(res,'{fields,gross_cents}','261000'),raw) is not null
 or rr_dispatch_private.file_return_layover(f,m,jsonb_set(res,'{layoverEvidence,offsetPairs}','2'),raw) is not null
 or rr_dispatch_private.file_return_layover(f,m,res,'AAAA') is not null
 or rr_dispatch_private.file_return_layover(f,m,res-'mc',raw) is not null then raise exception 'Mismatch applied';end if;
 m.sender:='wrong@example.test';
 if rr_dispatch_private.file_return_layover(f,m,res,raw) is not null then raise exception 'Wrong sender';end if;
 m.sender:=em;
 m.subject:='IEL PO '||num||' - Revised Rate Confirmation Ready';
 if rr_dispatch_private.file_return_layover(f,m,res,raw) is not null then raise exception 'Unsigned revision';end if;
 m.subject:='IEL PO '||num||' - Revised Rate Confirmation Signed';
 update rr_dispatch_private.broker_watch_state set lease_id=test_lease,lease_until=clock_timestamp()+interval '2 minutes' where owner_id=own;
 insert into rr_dispatch_private.rate_auto(file_id,owner_id,sha,state,lease_id,ticket_hash,consumed_at,expires_at)
 values(f.id,own,f.sha256,'reading',test_lease,extensions.digest(t,'sha256'),clock_timestamp(),clock_timestamp()+interval '60 seconds');
 if not public.rr_rate_auto_result(test_lease,f.id,t,res,raw,null) then raise exception 'Worker rejected';end if;
 select filed_document_id into chosen from rr_dispatch_private.rate_mail_files where id=f.id;
 if chosen is null then
    perform rr_dispatch_private.file_return_layover(f,m,res,raw);
    raise exception 'Valid signed revision did not file';
 end if;
 if not exists(select 1 from public.rr_lease_loads where id=k and gross_cents=260000 and operator_id=oper and steps=before_steps and status=saved.status)
   or not exists(select from public.rr_lease_documents where id=chosen and load_id=k and is_current and is_ready and operator_visible and revision=2 and sha256=sha)
   or not exists(select from public.rr_lease_documents where id=d and not is_current)
   or not exists(select from public.rr_lease_mail_events where document_id=chosen and not verified_for_billing)
   or not rr_lease_private.product_return_open(k)
   or exists(select from public.rr_lease_documents where load_id=k and kind='invoice')
   or exists(select from rr_lease_private.company_auto_invoice_jobs where load_id=k)
   or exists(select from public.rr_lease_factoring where load_id=k)
   or public.rr_rate_auto_result(test_lease,f.id,t,res,raw,null)
   or rr_dispatch_private.file_return_layover(f,m,res,raw) is not null
   then raise exception 'Revision/hold invariant failed';end if;
end $test$;
rollback;
