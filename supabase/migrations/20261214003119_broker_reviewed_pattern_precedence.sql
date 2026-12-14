-- Reuse office-reviewed corrections in scheduled intake with the same
-- precedence as interactive review. Category memory grants no action authority.
begin;
set local lock_timeout='4s';
create or replace function rr_dispatch_private.broker_pattern_replay(p_lease uuid)
returns integer language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); n integer;
begin
  if office is null then return 0;end if;
  with candidates as (
    select a.owner_id,a.load_id,a.message_id,
      jsonb_agg(case when x.category is not null then i.item||jsonb_build_object('category',x.category,'origin',x.origin)
        else i.item end order by i.ord) items
    from rr_dispatch_private.broker_operational_review a
    join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    cross join lateral jsonb_array_elements(a.items) with ordinality i(item,ord)
    left join rr_dispatch_private.broker_requirement_memory m on m.owner_id=office and m.pattern_key=i.item->>'key'
    left join rr_dispatch_private.broker_pattern_attempts p on p.owner_id=office and p.pattern_key=i.item->>'key' and p.completed_at is not null
    cross join lateral (select case when not rr_dispatch_private.broker_quote_is_noise(i.item->>'quote') then
      case when m.category is not null then m.category
        when i.item->>'origin' in ('unclassified','ai') then coalesce(rr_dispatch_private.broker_local_category(i.item->>'quote'),p.category)
      end end category,
      case when m.category is not null then 'learned' when rr_dispatch_private.broker_local_category(i.item->>'quote') is not null then 'local' else 'ai' end origin) x
    where a.owner_id=office and a.analyzed_at is not null and a.received_at>clock_timestamp()-interval '7 days'
      and o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    group by a.owner_id,a.load_id,a.message_id,a.items
    having bool_or(x.category is not null and (x.category is distinct from i.item->>'category' or x.origin is distinct from i.item->>'origin'))
    order by max(a.received_at) desc limit 100
  )
  update rr_dispatch_private.broker_operational_review a set items=c.items
    from candidates c where a.owner_id=c.owner_id and a.load_id=c.load_id and a.message_id=c.message_id;
  get diagnostics n=row_count;
  return n;
end $fn$;
revoke all on function rr_dispatch_private.broker_pattern_replay(uuid) from public,anon,authenticated;
grant execute on function rr_dispatch_private.broker_pattern_replay(uuid) to service_role;
notify pgrst,'reload schema';
commit;
