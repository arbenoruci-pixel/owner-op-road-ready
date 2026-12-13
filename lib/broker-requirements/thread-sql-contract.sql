-- Disposable synthetic PostgreSQL only.
begin;
do $$
declare owner_ uuid:='00000000-0000-4000-8000-000000000001'; lid uuid:='00000000-0000-4000-8000-000000000030';
  job_ uuid:='00000000-0000-4000-8000-000000000050'; direct_ jsonb:='{"mode":"broker"}';
  group_ jsonb:='{"mode":"thread","thread":{"messageId":"synthetic-message","internetMessageId":"<fixture@broker.example>","subject":"Re: Load #123456","to":["dispatch@broker.example","tracking@broker.example"],"cc":["chain@broker.example"],"sender":"dispatch@broker.example"}}';
  choices jsonb; revision_ uuid;
begin
  if public.rr_broker_mail_route_context('00000000-0000-4000-8000-000000000002',lid) is not null then raise exception 'Wrong owner read route';end if;
  if has_function_privilege('authenticated','public.rr_broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb)','execute')
    or has_function_privilege('authenticated','public.rr_broker_mail_route_snapshot(uuid,uuid,text,text,int)','execute') then raise exception 'Service-only RPC exposed';end if;
  choices:=jsonb_build_object('pickup_arrival',direct_,'pickup_documents',group_,'delivery_arrival',direct_,'pod',group_);
  revision_:=public.rr_broker_mail_routes_save(owner_,lid,'dispatch@broker.example','123456',null,choices);
  if revision_ is null then raise exception 'Owner route save failed';end if;
  if public.rr_broker_mail_route_snapshot(lid,job_,'pod','dispatch@broker.example',0)<>group_ then raise exception 'POD not routed to thread';end if;
  if public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'delivery_arrival','dispatch@broker.example',0)<>direct_ then raise exception 'Arrival did not retain broker-only setting';end if;
  if public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'pickup_documents','dispatch@broker.example',1)<>direct_ then raise exception 'Legacy multipart changed route';end if;
  if public.rr_broker_mail_routes_save(owner_,lid,'dispatch@broker.example','123456',null,choices) is not null then raise exception 'Stale route write accepted';end if;
  choices:=jsonb_build_object('pickup_arrival',direct_,'pickup_documents',direct_,'delivery_arrival',direct_,'pod',direct_);
  if public.rr_broker_mail_routes_save(owner_,lid,'dispatch@broker.example','123456',revision_,choices) is null then raise exception 'Route update failed';end if;
  if public.rr_broker_mail_route_snapshot(lid,job_,'pod','dispatch@broker.example',0)<>group_ then raise exception 'Retry changed approved route';end if;
  if public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'pod','dispatch@broker.example',0)<>direct_ then raise exception 'New job ignored updated setting';end if;
  update public.rr_lease_loads set load_number='543210' where id=lid;
  begin
    perform public.rr_broker_mail_route_snapshot(lid,gen_random_uuid(),'pod','dispatch@broker.example',0);
    raise exception 'Changed load accepted';
  exception when others then if sqlerrm='Changed load accepted' then raise;end if;end;
end $$;
rollback;
