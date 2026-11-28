begin;
set local lock_timeout = '4s';

-- Driver-reported completion and originals are independent of billing approval.
create table rr_lease_private.driver_stop_completions (
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null, done_at timestamptz not null default now(), actor uuid not null,
  primary key(load_id,stop_key)
);
create table rr_lease_private.driver_stop_pods (
  document_id uuid primary key, -- normal original or post-invoice addendum
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null, attached_at timestamptz not null default now()
);
create index driver_stop_pods_load on rr_lease_private.driver_stop_pods(load_id,stop_key);
alter table rr_lease_private.driver_stop_completions enable row level security;
alter table rr_lease_private.driver_stop_pods enable row level security;
revoke all on rr_lease_private.driver_stop_completions, rr_lease_private.driver_stop_pods from public,anon,authenticated,service_role;

-- Existing assignments store ordered title/detail rows. Structured stop fields
-- can also be supplied. Keep free-form dispatch instructions out of the route.
create function rr_lease_private.route_stops(l public.rr_lease_loads)
returns setof jsonb language plpgsql stable set search_path='' as $$
declare
  step jsonb; t text[]; kind text; addr text; m text[]; detail text; first_pick int; last_drop int;
  stops jsonb[]:='{}'; s jsonb; pickup jsonb; delivery jsonb; k text;
  occurrences jsonb:='{}'; occurrence int; i int; pn int:=0; dn int:=0;
begin
  pickup:=jsonb_strip_nulls(jsonb_build_object('kind','pickup','address',nullif(l.pickup_address,''),'at',l.pickup_at,'zone',l.pickup_timezone,'reference',l.pickup_number));
  delivery:=jsonb_strip_nulls(jsonb_build_object('kind','delivery','address',nullif(l.delivery_address,''),'at',l.delivery_at,'zone',l.delivery_timezone,'reference',l.delivery_number));
  for step in select value from jsonb_array_elements(case when jsonb_typeof(l.steps)='array' then l.steps else '[]'::jsonb end) loop
    t:=regexp_split_to_array(trim(step->>'title'),'\s*[·|]\s*');
    kind:=lower(coalesce(step->>'kind',step->>'type',t[1]));
    if kind ~ '^(pick[ -]?up)(\s*#?\s*[0-9]+)?$' then kind:='pickup';
    elsif kind ~ '^(final )?(delivery|drop[ -]?off|drop)(\s*#?\s*[0-9]+)?$' then kind:='delivery';
    else continue; end if;
    detail:=nullif(trim(step->>'detail'),'');
    m:=regexp_match(detail,'^(.+?,\s*[A-Za-z]{2}\s+[0-9]{5}(?:-[0-9]{4})?)(?:[.[:space:]]+|$)(.*)$');
    addr:=coalesce(nullif(trim(step->>'address'),''),m[1]);
    stops:=array_append(stops,jsonb_strip_nulls(jsonb_build_object('kind',kind,'address',addr,
      'place',coalesce(nullif(step->>'place',''),nullif(t[2],'')),'schedule',coalesce(step->>'schedule',nullif(array_to_string(t[3:],' · '),'')),
      'at',step->>'at','zone',step->>'zone','reference',step->>'reference','note',nullif(coalesce(m[2],detail),''),
      'id',nullif(step->>'id',''),'final',coalesce(t[1] ~* '^final ',false))));
    if kind='pickup' then first_pick:=coalesce(first_pick,cardinality(stops)); else last_drop:=cardinality(stops); end if;
  end loop;
  if first_pick is null then
    stops:=array_prepend(pickup,stops); last_drop:=last_drop+1;
  else stops[first_pick]:=pickup || stops[first_pick]; end if;
  if last_drop is null then stops:=array_append(stops,delivery);
  elsif coalesce((stops[last_drop]->>'final')::boolean,false) or stops[last_drop]->>'address' is null or l.delivery_address is null
     or regexp_replace(lower(stops[last_drop]->>'address'),'[^[:alnum:]]','','g')=regexp_replace(lower(l.delivery_address),'[^[:alnum:]]','','g')
  then stops[last_drop]:=delivery || stops[last_drop];
  else stops:=array_append(stops,delivery); end if;
  for i in 1..cardinality(stops) loop
    s:=stops[i]; kind:=s->>'kind';
    if kind='pickup' then pn:=pn+1; else dn:=dn+1; end if;
    k:=kind||':'||lower(coalesce(s->>'id',nullif(trim(s->>'address'),''),s->>'place','pending'));
    if s->>'id' is null and exists (
      select from unnest(stops) with ordinality as same(candidate,ord)
      where ord<>i and candidate->>'kind'=kind and lower(candidate->>'address')=lower(s->>'address')
    ) then
      k:=k||':'||lower(concat_ws('|',s->>'place',s->>'reference',s->>'schedule',s->>'at'));
    end if;
    k:=md5(k);
    occurrence:=coalesce((occurrences->>k)::int,0)+1;
    occurrences:=jsonb_set(occurrences,array[k],to_jsonb(occurrence));
    return next (s-'id'-'final')||jsonb_build_object('key',k||'-'||occurrence,'number',case when kind='pickup' then pn else dn end);
  end loop;
end $$;

create function public.rr_lease_driver_route(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(s.stop||jsonb_build_object('doneAt',c.done_at,'pods',coalesce(p.docs,'[]'::jsonb)) order by s.ord),'[]')
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  cross join lateral rr_lease_private.route_stops(l) with ordinality s(stop,ord)
  left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s.stop->>'key'
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',x.document_id,'name',coalesce(d.file_name,a.file_name),
      'original',coalesce(d.is_ready and d.operator_visible,false),'rejected',e.rejected_at is not null) order by x.attached_at,x.document_id) docs
    from rr_lease_private.driver_stop_pods x left join public.rr_lease_documents d on d.id=x.document_id and d.load_id=x.load_id
    left join public.rr_lease_mail_events e on e.document_id=d.id
    left join rr_lease_private.pod_addenda a on a.document_id=x.document_id and a.load_id=x.load_id
    where x.load_id=l.id and x.stop_key=s.stop->>'key'
  ) p on true
  where l.id=p_load_id and (o.carrier_user_id=auth.uid() or (l.status<>'staging' and o.workspace_kind='leased' and o.driver_user_id=auth.uid()))
$$;

create function public.rr_lease_driver_stop_done(p_load_id uuid,p_stop_key text)
returns boolean language plpgsql security definer set search_path='' as $$
declare l public.rr_lease_loads;
begin
  select a.* into l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
    where a.id=p_load_id and o.workspace_kind='leased' and o.driver_user_id=auth.uid()
    and a.status in ('assigned','picked_up','delivered') and a.load_type='FREIGHT' for share of a,o;
  if not found then raise exception 'Assigned load unavailable' using errcode='42501'; end if;
  if not exists(select from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key) then
    raise exception 'Route changed. Refresh the load.' using errcode='22023'; end if;
  insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values(l.id,p_stop_key,auth.uid()) on conflict do nothing;
  return true;
end $$;

-- Called inside the original upload transaction, after its authorization, byte
-- checks and retry handling. A stale/wrong stop rolls back the entire upload.
create function rr_lease_private.attach_driver_stop_pod(receipt jsonb, sk text)
returns jsonb language plpgsql set search_path='' as $$
declare lid uuid:=(receipt->>'loadId')::uuid; did uuid:=(receipt->>'documentId')::uuid;
begin
  if not exists(select from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
    where l.id=lid and s->>'key'=sk and s->>'kind'='delivery') then
    raise exception 'Route changed. Refresh the load.' using errcode='22023'; end if;
  insert into rr_lease_private.driver_stop_pods(document_id,load_id,stop_key) values(did,lid,sk) on conflict do nothing;
  if not exists(select from rr_lease_private.driver_stop_pods where document_id=did and load_id=lid and stop_key=sk) then
    raise exception 'Original already filed; carrier review required' using errcode='23505'; end if;
  return receipt || jsonb_build_object('stopKey',sk);
end $$;

create function public.rr_lease_commit_stop_pod(p_upload_id uuid,p_base64 text,p_sha256 text,p_mime text,p_stop_key text)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.attach_driver_stop_pod(public.rr_lease_step2b_commit_upload(p_upload_id,p_base64,p_sha256,p_mime),p_stop_key)
$$;
create function public.rr_lease_stop_pod_addendum(p_load_id uuid,p_request_id uuid,p_file_name text,p_mime text,p_base64 text,p_sha256 text,p_stop_key text)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.attach_driver_stop_pod(public.rr_lease_pod_addendum(p_load_id,p_request_id,p_file_name,p_mime,p_base64,p_sha256),p_stop_key)
$$;

revoke all on function rr_lease_private.route_stops(public.rr_lease_loads),rr_lease_private.attach_driver_stop_pod(jsonb,text),
  public.rr_lease_driver_route(uuid),public.rr_lease_driver_stop_done(uuid,text),public.rr_lease_commit_stop_pod(uuid,text,text,text,text),
  public.rr_lease_stop_pod_addendum(uuid,uuid,text,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_driver_route(uuid),public.rr_lease_driver_stop_done(uuid,text),
  public.rr_lease_commit_stop_pod(uuid,text,text,text,text),public.rr_lease_stop_pod_addendum(uuid,uuid,text,text,text,text,text) to authenticated;
commit;
