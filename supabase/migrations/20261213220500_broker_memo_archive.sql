-- Office-only memo cleanup. The actual email, workflow, broker requirements,
-- sender settings, logbooks, financial records and AI budgets are untouched.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.broker_memo_archive(
  owner_id uuid not null references auth.users(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  memo_id text not null check(memo_id~'^[0-9a-f]{64}$'),
  message_id text not null check(length(message_id) between 1 and 2048),
  archived_through timestamptz not null,
  archived boolean not null,
  changed_at timestamptz not null default clock_timestamp(),
  primary key(owner_id,load_id,memo_id)
);
alter table rr_dispatch_private.broker_memo_archive enable row level security;
revoke all on rr_dispatch_private.broker_memo_archive from public,anon,authenticated,service_role;

create function rr_dispatch_private.memo_inbox()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if office is null or office is distinct from auth.uid() then raise insufficient_privilege using message='Office owner required';end if;
  return coalesce((
    with source as (
      select item,l.id load_id,l.status,
        encode(sha256(convert_to(l.id::text||':'||lower(btrim(item->>'quote')),'UTF8')),'hex') memo_id,
        (item->>'receivedAt')::timestamptz received_at
      from jsonb_array_elements(rr_dispatch_private.broker_operational_inbox()) item
      join public.rr_lease_loads l on l.id=(item->>'loadId')::uuid
      join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null
      where nullif(btrim(item->>'quote'),'') is not null and nullif(item->>'messageId','') is not null
        and item->>'receivedAt' is not null
    ), latest as (
      select distinct on(load_id,memo_id) * from source order by load_id,memo_id,received_at desc,item->>'messageId' desc
    )
    select jsonb_agg(s.item||jsonb_build_object('memoId',s.memo_id,'loadStatus',s.status,
      'archived',coalesce(a.archived and a.archived_through>=s.received_at,false))
      order by s.received_at desc,s.memo_id)
    from latest s left join rr_dispatch_private.broker_memo_archive a on a.owner_id=office and a.load_id=s.load_id and a.memo_id=s.memo_id
  ),'[]'::jsonb);
end $fn$;

create function rr_dispatch_private.memo_archive_set(p_items jsonb,p_archived boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); current_ jsonb; item_ jsonb; entry_ jsonb; matches_ int;
begin
  if office is null or office is distinct from auth.uid() then raise insufficient_privilege using message='Office owner required';end if;
  if p_archived is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 250 then return false;end if;
  perform pg_advisory_xact_lock(hashtextextended('broker-memo-archive:'||office::text,0));
  current_:=rr_dispatch_private.memo_inbox();
  -- Validate every selected row before any mutation. If a newer message is
  -- visible, the old selection cannot archive that unseen evidence.
  if (select count(distinct i->>'memoId') from jsonb_array_elements(p_items) i)<>jsonb_array_length(p_items) then return false;end if;
  for entry_ in select value from jsonb_array_elements(p_items) loop
    select count(*) into matches_ from jsonb_array_elements(current_) x where x->>'memoId'=entry_->>'memoId'
      and x->>'loadId'=entry_->>'loadId' and x->>'messageId'=entry_->>'messageId';
    if matches_<>1 then return false;end if;
  end loop;
  for entry_ in select value from jsonb_array_elements(p_items) loop
    select x into item_ from jsonb_array_elements(current_) x where x->>'memoId'=entry_->>'memoId'
      and x->>'loadId'=entry_->>'loadId' and x->>'messageId'=entry_->>'messageId';
    if p_archived then
      insert into rr_dispatch_private.broker_memo_archive(owner_id,load_id,memo_id,message_id,archived_through,archived)
        values(office,(item_->>'loadId')::uuid,item_->>'memoId',item_->>'messageId',(item_->>'receivedAt')::timestamptz,true)
      on conflict(owner_id,load_id,memo_id) do update set message_id=excluded.message_id,
        archived_through=greatest(rr_dispatch_private.broker_memo_archive.archived_through,excluded.archived_through),
        archived=true,changed_at=clock_timestamp();
    else
      update rr_dispatch_private.broker_memo_archive set archived=false,changed_at=clock_timestamp()
        where owner_id=office and load_id=(item_->>'loadId')::uuid and memo_id=item_->>'memoId'
          and archived_through=(item_->>'receivedAt')::timestamptz and message_id=item_->>'messageId';
    end if;
  end loop;
  return true;
end $fn$;
create function public.rr_company_broker_memo_inbox()
returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.memo_inbox() $fn$;
create function public.rr_company_broker_memo_archive(p_items jsonb,p_archived boolean)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.memo_archive_set(p_items,p_archived) $fn$;
revoke all on function rr_dispatch_private.memo_inbox(),rr_dispatch_private.memo_archive_set(jsonb,boolean),
  public.rr_company_broker_memo_inbox(),public.rr_company_broker_memo_archive(jsonb,boolean) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.memo_inbox(),rr_dispatch_private.memo_archive_set(jsonb,boolean),
  public.rr_company_broker_memo_inbox(),public.rr_company_broker_memo_archive(jsonb,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
