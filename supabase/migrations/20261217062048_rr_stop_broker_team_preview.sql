-- Limited dispatch preview for the assigned operator. No mailbox IDs, contents or unrelated contacts.
create or replace function rr_lease_private.stop_broker_team(p_load_id uuid, p_stop_key text, p_event text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 actor_ uuid:=auth.uid(); l public.rr_lease_loads; direct_ text; selected_ jsonb;
 owner_ uuid; kind_ text; submitted_ boolean:=false; arr_ rr_lease_private.driver_stop_arrivals;
begin
 if actor_ is null or p_event is null or p_event not in ('arrival','finish') then return null;end if;
 select src.* into l from public.rr_lease_loads src
 join public.rr_lease_operators o on o.id=src.operator_id
 join auth.users u on u.id=actor_ and u.email_confirmed_at is not null
 where src.id=p_load_id and src.load_type='FREIGHT' and src.cancelled_at is null
 and src.status in ('assigned','picked_up','delivered') and src.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
 and o.company_archived_at is null and o.carrier_user_id=rr_dispatch_private.broker_watch_owner()
 and (o.carrier_user_id=actor_ or (o.workspace_kind='leased' and o.driver_user_id=actor_))
 and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=src.id);
 if not found then return null;end if;
 select s->>'kind' into kind_ from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key;
 if kind_ is null or kind_ not in ('pickup','delivery') then return null;end if;
 owner_:=rr_dispatch_private.broker_watch_owner();
 direct_:=rr_lease_private.pickup_bol_recipient(l);
 if direct_ is null then return jsonb_build_object('state','missing');end if;
 if p_event='arrival' then
   select * into arr_ from rr_lease_private.driver_stop_arrivals a where a.load_id=l.id and a.stop_key=p_stop_key
     and a.carrier_user_id=owner_ and a.kind=kind_ order by a.arrived_at desc limit 1;
   if found then
     if arr_.broker_status is null or arr_.broker_status='review' then return jsonb_build_object('state','unsent');end if;
     if arr_.broker_recipient is distinct from direct_ then return null;end if;
     select s.route into selected_ from rr_dispatch_private.broker_mail_route_snapshots s
      where s.load_id=l.id and s.job_id=arr_.id and s.event=kind_||'_arrival' and s.load_number=l.load_number and s.broker_email=direct_;
     submitted_:=coalesce(arr_.broker_status='accepted',false);
   end if;
 end if;
 if selected_ is null and not submitted_ then
   select r.settings->(case when p_event='arrival' then kind_||'_arrival' when kind_='delivery' then 'pod' else 'pickup_documents' end) into selected_
   from rr_dispatch_private.broker_mail_routes r where r.load_id=l.id and r.broker_email=direct_ and r.owner_id=owner_
     and r.load_number=l.load_number and r.source_conversation is not null;
 end if;
 return jsonb_build_object('state',case when submitted_ then 'submitted' else 'preview' end,
   'assigned',direct_,'to',coalesce(selected_#>'{thread,to}','[]'::jsonb),
   'cc',coalesce(selected_#>'{thread,cc}','[]'::jsonb),'threaded',coalesce(selected_->>'mode'='thread',false));
end $$;
revoke all on function rr_lease_private.stop_broker_team(uuid,text,text) from public,anon,authenticated;
grant execute on function rr_lease_private.stop_broker_team(uuid,text,text) to authenticated;
create or replace function public.rr_stop_broker_team(p_load_id uuid,p_stop_key text,p_event text)
returns jsonb language sql stable security invoker set search_path=''
begin atomic
  select rr_lease_private.stop_broker_team(p_load_id,p_stop_key,p_event);
end;
revoke all on function public.rr_stop_broker_team(uuid,text,text) from public,anon,authenticated;
grant execute on function public.rr_stop_broker_team(uuid,text,text) to authenticated;
