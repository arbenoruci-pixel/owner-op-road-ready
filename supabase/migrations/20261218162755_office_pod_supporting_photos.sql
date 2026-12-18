-- Owner-reviewed office originals and explicit supporting-photo filing.
-- Original bytes and driver provenance remain unchanged. No send is queued.
begin;
set local lock_timeout='4s';
create or replace function public.rr_company_confirm_office_pod(p_load_id uuid,p_document_id uuid,p_sha256 text,p_delivery integer,p_total integer,p_previous_document_id uuid default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare trip public.rr_lease_loads; d public.rr_lease_documents; ev public.rr_lease_mail_events; selected_stop text;
begin
 trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
 if p_delivery is null or p_delivery not between 1 and p_total then raise exception 'Check delivery number';end if;
 select s->>'key' into selected_stop from rr_lease_private.route_stops(trip) s
   where s->>'kind'='delivery' and (s->>'number')::integer=p_delivery;
 select * into d from public.rr_lease_documents where id=p_document_id and load_id=trip.id and kind='pod'
   and is_ready and is_current and sha256=p_sha256 for share;
 if not found or p_sha256 !~ '^[a-f0-9]{64}$' or not public.rr_lease_original_ready(d.id) then
   raise exception 'Current original POD required';end if;
 if selected_stop is null or exists(select from rr_lease_private.driver_stop_pods a where a.document_id=d.id
   and (a.load_id<>trip.id or a.stop_key<>selected_stop)) then raise exception 'Check this delivery before approving its POD';end if;
 if p_delivery=p_total and trip.final_pod_id is not null and trip.final_pod_id<>d.id then
   raise exception 'A different final POD already exists';end if;
 select * into ev from public.rr_lease_mail_events where document_id=d.id for update;
 if found and (ev.load_id is distinct from trip.id or ev.carrier_user_id is distinct from auth.uid()
   or ev.sha256 is distinct from d.sha256 or ev.source_kind is distinct from 'owner_upload' or ev.rejected_at is not null) then
   raise exception 'Use the existing evidence review workflow';end if;
 if (select count(*) from public.rr_lease_mail_events where document_id=d.id)>1 then
   raise exception 'Check the original evidence before approval';end if;
 perform rr_lease_private.step3_decide(auth.uid(),'INVOICE_OFFICE_POD',d.id,
   jsonb_build_object('loadId',trip.id,'sha256',d.sha256,'delivery',p_delivery,'total',p_total),
   'Owner reviewed the saved original POD and confirmed its delivery coverage.');
 if ev.id is null then
   insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,sha256,verified_for_billing,evidence)
   values(auth.uid(),trip.id,d.id,'chat:office-pod-review:'||d.id,'owner_upload',d.sha256,true,
     'Office review of saved original; this record does not indicate email delivery.');
 elsif not ev.verified_for_billing then
   -- Preserve the original sender, message, hash and evidence. This is an
   -- authenticated review of existing office provenance, not a mail receipt.
   update public.rr_lease_mail_events set verified_for_billing=true where id=ev.id;
 end if;
 if p_delivery=p_total then update public.rr_lease_loads set final_pod_id=d.id where id=trip.id;end if;
 return public.rr_lease_pod_cover_delivery(trip.id,p_delivery,p_total,d.id,p_previous_document_id);
end;$$;
revoke all on function public.rr_company_confirm_office_pod(uuid,uuid,text,integer,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_confirm_office_pod(uuid,uuid,text,integer,integer,uuid) to authenticated;

create function public.rr_company_file_supporting_photo(p_load_id uuid,p_document_id uuid,p_sha256 text,p_total integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare trip public.rr_lease_loads; d public.rr_lease_documents; ev public.rr_lease_mail_events;
 reason_ constant text:='Filed as supporting photo; not signed proof of delivery.';
begin
 trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
 select * into d from public.rr_lease_documents where id=p_document_id and load_id=trip.id and kind='pod'
   and is_ready and sha256=p_sha256 and mime_type in ('image/jpeg','image/png','image/webp') for share;
 if not found or not public.rr_lease_original_ready(d.id) then raise exception 'Open the original photo first';end if;
 select * into ev from public.rr_lease_mail_events where document_id=d.id and load_id=trip.id
   and carrier_user_id=auth.uid() and source_kind='driver_upload' and sha256=d.sha256 for update;
 if not found or ev.verified_for_billing or trip.final_pod_id=d.id or exists(
   select from rr_lease_private.pod_delivery_links where load_id=trip.id and document_id=d.id) then
   raise exception 'A signed delivery proof cannot be filed as a supporting photo';end if;
 if ev.rejected_at is not null then
   if ev.rejection_reason=reason_ then return true;end if;
   raise exception 'This POD already has a review decision';
 end if;
 if not d.is_current then raise exception 'Current photo required';end if;
 perform public.rr_lease_step2b_review_pod(d.id,false,false,reason_);
 return true;
end;$$;
revoke all on function public.rr_company_file_supporting_photo(uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_file_supporting_photo(uuid,uuid,text,integer) to authenticated;

-- Decorate the existing guarded projection, keeping all billing blockers and
-- coverage checks intact. A photo is recognized only after the explicit review.
alter function rr_lease_private.packet_draft(uuid,uuid,integer,uuid) rename to packet_draft_before_supporting_photos;
create function rr_lease_private.packet_draft(p_owner uuid,p_after_load_id uuid,p_limit integer,p_load_id uuid)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_set(item,'{notifications}',coalesce((
   select jsonb_agg(n||jsonb_build_object('mime_type',d.mime_type,'supporting_photo',
     coalesce(m.rejected_at is not null and m.rejection_reason='Filed as supporting photo; not signed proof of delivery.',false)) order by pos)
   from jsonb_array_elements(item->'notifications') with ordinality as notes(n,pos)
   left join public.rr_lease_documents d on d.id=(n->>'document_id')::uuid and d.load_id=(item->>'load_id')::uuid
   left join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=d.load_id and m.carrier_user_id=p_owner
     and m.sha256=d.sha256 and m.source_kind='driver_upload'
 ),'[]'::jsonb)) order by ord),'[]'::jsonb)
 from jsonb_array_elements(rr_lease_private.packet_draft_before_supporting_photos(p_owner,p_after_load_id,p_limit,p_load_id)) with ordinality as drafts(item,ord)
$$;
revoke all on function rr_lease_private.packet_draft(uuid,uuid,integer,uuid),rr_lease_private.packet_draft_before_supporting_photos(uuid,uuid,integer,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
