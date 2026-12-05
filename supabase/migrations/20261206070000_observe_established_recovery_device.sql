begin;
-- Read the existing installation binding. A recovery URL cannot register an
-- installation, take a lease, complete a transfer or change its generation.
create function public.rr_recovery_device_v1(p_device uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  sid uuid:=(auth.jwt()->>'session_id')::uuid;
  holder road_ready_private.active_devices;
begin
  if actor is null or sid is null or p_device is null or
    not exists(select 1 from auth.sessions s where s.id=sid and s.user_id=actor) or
    not coalesce((public.owner_op_access_v1()->>'approved')::boolean,false)
    then raise exception 'Approved current session required' using errcode='42501'; end if;
  select a.* into holder from road_ready_private.active_devices a
    where a.user_id=actor and a.session_id=sid and a.device_id=p_device and a.generation>0;
  if not found then return jsonb_build_object('active',false); end if;
  return jsonb_build_object('active',true,'generation',holder.generation,'receive',holder.receive_pending,
    'uid',actor,'sid',sid,'deviceId',p_device);
end;
$$;
revoke all on function public.rr_recovery_device_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_recovery_device_v1(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
