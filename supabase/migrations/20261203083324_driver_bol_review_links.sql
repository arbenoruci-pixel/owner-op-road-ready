begin;
set local lock_timeout = '4s';

-- A bearer opens exactly one verified pickup original. Only the issuing RPC
-- can create grants. A second draft on the same day reuses its link.
create table rr_lease_private.pickup_bol_review_grants (
  token uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.rr_lease_documents(id) on delete cascade,
  actor uuid not null references auth.users(id) on delete cascade,
  stop_key text not null,
  recipient text not null,
  issue_day date not null default (now() at time zone 'UTC')::date,
  expires_at timestamptz not null default now() + interval '72 hours',
  unique (document_id, actor, stop_key, recipient, issue_day)
);
alter table rr_lease_private.pickup_bol_review_grants enable row level security;
revoke all on rr_lease_private.pickup_bol_review_grants from public, anon, authenticated, service_role;

create function public.rr_issue_bol_review(p_load_id uuid, p_stop_key text, p_document_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  assigned text;
  doc public.rr_lease_documents;
  grant_row rr_lease_private.pickup_bol_review_grants;
begin
  select rr_lease_private.pickup_bol_recipient(l) into assigned
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=rr_lease_private.pod_office_mail_carrier()
      and not exists (select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
    for share of l,o;
  if not found then raise insufficient_privilege using message='Pickup BOL unavailable'; end if;
  select * into doc from rr_lease_private.pickup_bol_documents(auth.uid(),p_load_id,p_stop_key) d where d.id=p_document_id;
  if not found then raise insufficient_privilege using message='Pickup BOL unavailable'; end if;

  delete from rr_lease_private.pickup_bol_review_grants g where g.document_id=doc.id
    and (g.expires_at<=now() or g.recipient is distinct from assigned);
  if assigned is not null and doc.storage_backend='database' and doc.byte_size between 1 and 2900000
      and doc.mime_type in ('application/pdf','image/jpeg','image/png','image/webp') then
    insert into rr_lease_private.pickup_bol_review_grants as g(document_id,actor,stop_key,recipient)
      values(doc.id,auth.uid(),p_stop_key,assigned)
      on conflict (document_id,actor,stop_key,recipient,issue_day) do update set recipient=excluded.recipient
      returning * into grant_row;
  end if;
  return jsonb_build_object('token',grant_row.token,'expiresAt',grant_row.expires_at,'recipient',assigned,'cc','nartaexpress@hotmail.com');
end $$;

-- Only the Edge redeemer may use this RPC. Recheck the original
-- driver's access, pickup, and current assigned broker on every read.
create function public.rr_read_bol_review(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  doc public.rr_lease_documents;
  original bytea;
begin
  select verified.* into doc from rr_lease_private.pickup_bol_review_grants g
    join public.rr_lease_documents d on d.id=g.document_id
    join public.rr_lease_loads l on l.id=d.load_id
    join public.rr_lease_operators o on o.id=l.operator_id
    cross join lateral rr_lease_private.pickup_bol_documents(g.actor,l.id,g.stop_key) verified
   where g.token=p_token and g.expires_at>now() and verified.id=d.id and verified.storage_backend='database'
     and verified.byte_size between 1 and 2900000 and g.recipient=rr_lease_private.pickup_bol_recipient(l)
     and o.carrier_user_id=rr_lease_private.pod_office_mail_carrier()
     and not exists (select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id);
  if not found then return null; end if;
  select string_agg(c.bytes,''::bytea order by c.chunk_index) into original
    from rr_lease_private.document_chunks c where c.document_id=doc.id;
  if original is null or octet_length(original)<>doc.byte_size or encode(sha256(original),'hex')<>doc.sha256 then return null; end if;
  return jsonb_build_object('name',doc.file_name,'mime',doc.mime_type,'bytes',replace(encode(original,'base64'),chr(10),''));
end $$;
revoke all on function public.rr_issue_bol_review(uuid,text,uuid),public.rr_read_bol_review(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_issue_bol_review(uuid,text,uuid) to authenticated;
grant execute on function public.rr_read_bol_review(uuid) to service_role;
notify pgrst,'reload schema';
commit;
