begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
do $$
declare lid uuid:='00000000-0000-4000-8000-000000000030'; job uuid:=gen_random_uuid();
  t jsonb:=jsonb_build_object('messageId','fixture','internetMessageId','<id@broker.example>',
    'conversationId','booking','receivedAt',clock_timestamp(),'subject','Re: Load Tender for 123456',
    'sender','dispatch@broker.example','to',jsonb_build_array('dispatch@broker.example','tracking@broker.example'),'cc',jsonb_build_array('chain@broker.example'));
  route_ jsonb;
begin
  if public.rr_broker_auto_route_context(lid,job,'pod','dispatch@broker.example',0)->>'mode'<>'resolve' then raise exception 'New load did not request automatic lookup';end if;
  if public.rr_broker_mail_route_store(lid,'dispatch@broker.example','123456',
    jsonb_set(t,'{cc}',jsonb_build_array('other@competitor.example')),null) is not false then raise exception 'Other broker address accepted';end if;
  if public.rr_broker_mail_route_store(lid,'dispatch@broker.example','543210',t,null) is not false then raise exception 'Wrong load accepted';end if;
  if public.rr_broker_mail_route_store(lid,'dispatch@broker.example','123456',t,null) is not true then raise exception 'Verified route was not cached';end if;
  route_:=public.rr_broker_mail_route_snapshot(lid,job,'pod','dispatch@broker.example',0);
  if route_->>'mode'<>'thread' or route_->'thread'->>'conversationId'<>'booking' then raise exception 'Automatic POD routing missing';end if;
  if public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'pickup_arrival','dispatch@broker.example',0)->>'mode'<>'thread' then raise exception 'Automatic arrival routing missing';end if;
  if public.rr_broker_mail_route_store(lid,'dispatch@broker.example','123456',null,'ambiguous_thread') is not true then raise exception 'Fallback cache missing';end if;
  if public.rr_broker_mail_route_snapshot(lid,job,'pod','dispatch@broker.example',0)<>route_ then raise exception 'Retry changed the pinned team';end if;
  if public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'pod','dispatch@broker.example',0)->>'mode'<>'broker' then raise exception 'Ambiguity not isolated';end if;
end $$;
rollback;
