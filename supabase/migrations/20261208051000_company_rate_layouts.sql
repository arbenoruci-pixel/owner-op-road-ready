-- Only label/position digests and field names are shared within an office.
-- Original values, addresses, prices and PDF content stay out of this table.
begin;
set local lock_timeout='4s';

create table rr_dispatch_private.rate_layouts (
  owner_id uuid not null references auth.users(id) on delete cascade,
  layout_key text not null check (layout_key ~ '^[0-9a-f]{64}$'),
  anchors jsonb not null check (jsonb_typeof(anchors)='object' and octet_length(anchors::text)<=8192),
  learned_at timestamptz not null default clock_timestamp(),
  primary key (owner_id,layout_key)
);
alter table rr_dispatch_private.rate_layouts enable row level security;
revoke all on rr_dispatch_private.rate_layouts from public,anon,authenticated,service_role;

-- Called only by the two private definer functions. Serialize writes using
-- the same carrier lock as assignment, then recheck membership.
create function rr_dispatch_private.layout_owner(p_write boolean)
returns uuid language plpgsql security invoker set search_path='' as $fn$
declare
  actor uuid:=auth.uid();
  office uuid:=rr_lease_private.company_owner_for_actor(actor);
begin
  if office is null or actor is null then
    raise exception 'Company access required.' using errcode='42501';
  end if;
  if p_write then perform rr_lease_private.step2c_lock_carrier(office); end if;
  if rr_lease_private.company_access(office,actor) is not true
    or not exists(select from public.rr_lease_operators o where o.carrier_user_id=office
      and o.workspace_kind='carrier' and o.company_archived_at is null)
    or not exists(select from auth.users u where u.id=actor and u.email_confirmed_at is not null
      and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
      and to_jsonb(u)->>'deleted_at' is null
      and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)) then
    raise exception 'Company access required.' using errcode='42501';
  end if;
  return office;
end $fn$;
revoke all on function rr_dispatch_private.layout_owner(boolean) from public,anon,authenticated,service_role;

create function rr_dispatch_private.learn_rate_layout(p_load_id uuid,p_document_id uuid,p_layout_key text,p_rules jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare
  office uuid:=rr_dispatch_private.layout_owner(true);
  mapping jsonb;
  rule jsonb;
  anchor text;
begin
  if p_layout_key is null or p_layout_key !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_rules) is distinct from 'array'
    or octet_length(p_rules::text)>4096 then
    raise exception 'Invalid rate layout.' using errcode='22023';
  end if;
  if jsonb_array_length(p_rules)>24 then
    raise exception 'Too many rate layout fields.' using errcode='22023';
  end if;

  perform 1 from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id
    join public.rr_lease_documents d on d.load_id=l.id
    join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=l.id and m.sha256=d.sha256
    where l.id=p_load_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed')
      and l.cancelled_at is null and o.carrier_user_id=office and o.company_archived_at is null
      and d.id=p_document_id and d.kind='ratecon' and d.mime_type='application/pdf'
      and d.is_ready and d.is_current and d.operator_visible
      and m.carrier_user_id=office and m.source_kind='owner_upload'
      and m.message_id='myload:dispatch:'||d.id::text and m.rejected_at is null
    for share of l,o,d,m;
  if not found then
    raise exception 'A verified MyLoad rate confirmation is required.' using errcode='42501';
  end if;
  if jsonb_array_length(p_rules)=0 then return true; end if;

  select t.anchors into mapping from rr_dispatch_private.rate_layouts t
    where t.owner_id=office and t.layout_key=p_layout_key;
  mapping:=coalesce(mapping,'{}'::jsonb);
  for rule in select value from jsonb_array_elements(p_rules) loop
    if jsonb_typeof(rule)<>'object' then raise exception 'Invalid layout field.' using errcode='22023'; end if;
    if rule-array['field','anchor']<>'{}'::jsonb
       or jsonb_typeof(rule->'field') is distinct from 'string'
       or jsonb_typeof(rule->'anchor') is distinct from 'string'
       or rule->>'field' not in ('broker','loadNumber','gross','pickup','delivery','pu','del','pickupPlace',
         'deliveryPlace','pickupWindow','deliveryWindow','brokerEmail','brokerPhone')
       or rule->>'anchor' !~ '^[0-9a-f]{64}$' then
      raise exception 'Invalid layout field.' using errcode='22023';
    end if;
    anchor:=rule->>'anchor';
    if mapping ? anchor then
      -- A null marker persists across retries. Never guess between fields.
      if mapping->anchor is distinct from rule->'field' then
        mapping:=jsonb_set(mapping,array[anchor],'null'::jsonb);
      end if;
    elsif (select count(*) from jsonb_object_keys(mapping))<64 then
      mapping:=jsonb_set(mapping,array[anchor],rule->'field');
    end if;
  end loop;
  insert into rr_dispatch_private.rate_layouts(owner_id,layout_key,anchors) values(office,p_layout_key,mapping)
    on conflict(owner_id,layout_key) do update set anchors=excluded.anchors,learned_at=excluded.learned_at;
  -- Retain 128 recently learned layouts per company, each with at most 64 anchors.
  delete from rr_dispatch_private.rate_layouts r where r.owner_id=office and r.layout_key in (
    select t.layout_key from rr_dispatch_private.rate_layouts t where t.owner_id=office
    order by t.learned_at desc,t.layout_key offset 128
  );
  return true;
end $fn$;

create function rr_dispatch_private.rate_layout(p_layout_key text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if p_layout_key is null or p_layout_key !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid rate layout.' using errcode='22023';
  end if;
  -- Suppress a field when more than one distinct anchor could supply it.
  return (select coalesce(jsonb_agg(jsonb_build_object('field',f.field,'anchor',f.anchor) order by f.field),'[]'::jsonb)
    from (select a.value as field,min(a.key) as anchor from rr_dispatch_private.rate_layouts t
      cross join lateral jsonb_each_text(t.anchors) a
      where t.owner_id=office and t.layout_key=p_layout_key and a.value is not null
      group by a.value having count(*)=1) f);
end $fn$;

create function public.rr_company_learn_rate_layout(p_load_id uuid,p_document_id uuid,p_layout_key text,p_rules jsonb)
returns boolean language sql security invoker set search_path='' as $api$
  select rr_dispatch_private.learn_rate_layout(p_load_id,p_document_id,p_layout_key,p_rules)
$api$;
create function public.rr_company_rate_layout(p_layout_key text)
returns jsonb language sql security invoker set search_path='' as $api$
  select rr_dispatch_private.rate_layout(p_layout_key)
$api$;
revoke all on function rr_dispatch_private.learn_rate_layout(uuid,uuid,text,jsonb),
  rr_dispatch_private.rate_layout(text),public.rr_company_learn_rate_layout(uuid,uuid,text,jsonb),
  public.rr_company_rate_layout(text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.learn_rate_layout(uuid,uuid,text,jsonb),
  rr_dispatch_private.rate_layout(text),public.rr_company_learn_rate_layout(uuid,uuid,text,jsonb),
  public.rr_company_rate_layout(text) to authenticated;
notify pgrst,'reload schema';
commit;
