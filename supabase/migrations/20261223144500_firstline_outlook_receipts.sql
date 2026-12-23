-- FirstLine acknowledges both standard domain and invoice-first Outlook mail.
-- Require the actual Sent Items PDF, verified parent, matching total and exact
-- active invoice. The existing opt-in receipt-only audit path is unchanged.
-- No historic rows, permissions, payments or account settings are modified.
begin;
set local lock_timeout='4s';

CREATE OR REPLACE FUNCTION rr_dispatch_private.firstline_subject(p_subject text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case
  when p_subject like 'Automatic reply: Invoice %' then
   (select m[1] from regexp_match(p_subject,
     $re$^Automatic reply: Invoice (NEX-[A-Za-z0-9._-]{1,60}) [|] ([A-Za-z0-9][A-Za-z0-9&'(),. /_-]{0,119}) [|] Narta Express LLC [|] [$]([1-9][0-9]{0,2}(,[0-9]{3}){1,3}|0|[1-9][0-9]{0,11})[.][0-9]{2}$$re$) as r(m)
     where m[2] !~* 'NEX-|[0-9]+ +of +[0-9]+|supplemental')
  else (regexp_match(p_subject,'^Automatic reply: Narta Express LLC [|] Invoice (NEX-[A-Za-z0-9._-]{1,60})( [|] .{1,220})?$'))[1]
 end
 where length(p_subject)<=300 and p_subject !~ '[[:cntrl:]]'
  and p_subject !~* '[[:space:][:punct:]][0-9]+[[:space:]]+of[[:space:]]+[0-9]+[[:space:]]*$'
$function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.firstline_window(p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); finish timestamptz; start_ timestamptz;
begin
 if office is null then return null;end if;
 select window_end into finish from rr_dispatch_private.broker_watch_state where owner_id=office and lease_id=p_lease;
 if finish is null then return null;end if;
 insert into rr_dispatch_private.firstline_receipt_control(owner_id) values(office) on conflict do nothing;
 select checked_through into start_ from rr_dispatch_private.firstline_receipt_control where owner_id=office;
 if finish<=start_ then return null;end if;
 -- Graph can index a message after its received time. Discovery deduplicates
 -- by (owner_id,message_id) and never resets an existing receipt.
 return jsonb_build_object('from',coalesce(start_-interval '30 minutes',finish-interval '7 days'),'through',finish);
end $function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.firstline_submission_matches(p_owner uuid, p_message text, p_load uuid, p_revision integer)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select exists(
  select 1
  from rr_dispatch_private.firstline_receipt_evidence e
  join rr_lease_private.current_company_billing b on b.load_id=p_load and b.carrier_user_id=e.owner_id
    and b.invoice_number=e.invoice_number and b.status='invoiced' and b.source='outlook' and b.revision=p_revision
  join rr_lease_private.company_packet_attempts a on a.owner_id=e.owner_id and a.load_id=b.load_id
    and a.invoice_number=b.invoice_number and a.billing_revision+1=b.revision and a.status='accepted'
    and a.total_cents=b.amount_cents and a.total_cents>0 and a.finished_at=b.invoiced_at
    and a.packet_sha256=e.submission_sha256
    and b.sent_reference in ('Outlook accepted '||a.claim_id,'Owner verified in Sent Items '||a.claim_id)
  join public.rr_lease_documents d on d.id=a.packet_document_id and d.load_id=b.load_id
    and d.kind='invoice' and d.is_current and d.is_ready and d.sha256=a.packet_sha256
  left join rr_lease_private.company_resend_invoice_receipts r on r.claim_id=a.claim_id
  left join rr_lease_private.company_saved_domain_resends j on j.claim_id=a.claim_id
  left join lateral (
    select x.event_type,x.created_at,x.after_data
    from public.rr_lease_audit_events x
    where x.entity_type='load' and x.entity_id=b.load_id
      and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
      and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=p_revision::text
    order by x.created_at desc,x.event_type limit 1
  ) last_issue on true
  where e.owner_id=p_owner and e.message_id=p_message and e.status='recognized'
    and e.auth_pass and e.parent_id is not null and e.parent_id<>e.receipt_id
    and e.invoice_number='NEX-'||e.load_hint
    and (e.subject='Automatic reply: Narta Express LLC | Invoice '||e.invoice_number||' | Load '||e.load_hint
         or (e.submission_transport='outlook' and e.subject like 'Automatic reply: Invoice %'
             and rr_dispatch_private.firstline_subject(e.subject)=e.invoice_number
             and translate(split_part(e.subject,' | $',2),',.','')=lpad(b.amount_cents::text,greatest(3,length(b.amount_cents::text)),'0')))
    and e.received_at between e.submission_sent_at and e.submission_sent_at+interval '7 days'
    and not exists(select 1 from rr_lease_private.company_invoice_bounce_evidence n
      where n.load_id=b.load_id and n.original_message_id=e.parent_id)
    and not exists(select 1 from rr_lease_private.company_invoice_resend_drafts t
      where t.load_id=b.load_id and t.owner_id=p_owner and t.billing_revision=p_revision and t.status in ('sent','preparing','review'))
    and (
      (e.submission_transport='outlook' and r.claim_id is null and j.claim_id is null
       and e.submission_rate_sha256 is null and last_issue.created_at is null
       and e.submission_sent_at between a.claimed_at-interval '2 minutes' and a.finished_at+interval '2 minutes'
       and abs(extract(epoch from e.submission_sent_at-a.finished_at))<=120)
      or
      (e.submission_transport='domain' and e.parent_id~'^<[A-Za-z0-9._-]+@email[.]amazonses[.]com>$'
       and r.load_id=b.load_id and r.recipient='ffg@firstlinefundinggroup.com'
       and r.provider_status in ('submitted','delivered') and r.submitted_at<=e.received_at
       and abs(extract(epoch from e.submission_sent_at-r.submitted_at))<=120
       and (
         (j.claim_id is null and r.submitted_at between a.claimed_at and a.finished_at
          and e.submission_rate_sha256 is null and last_issue.created_at is null)
         or
         (j.load_id=b.load_id and j.owner_id=p_owner and j.status='submitted'
          and j.document_id=a.packet_document_id and j.billing_revision=p_revision
          and j.packet_sha256=a.packet_sha256 and j.rate_sha256 is not distinct from e.submission_rate_sha256
          and r.submitted_at between j.claimed_at and j.finished_at
          and last_issue.event_type='COMPANY_PACKET_DELIVERY_DISPUTED'
          and last_issue.created_at between r.submitted_at and e.received_at
          and last_issue.after_data->>'assertion'='provider_resubmitted'
          and last_issue.after_data->>'ownerReference'='Verified domain resend submitted: '||r.provider_message_id
          and exists(select 1 from public.rr_lease_audit_events x
            where x.entity_id=b.load_id and x.entity_type='load' and x.event_type='COMPANY_PACKET_BOUNCED'
              and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=p_revision::text
              and x.created_at between a.finished_at and j.claimed_at))
       ))
    )
 )
$function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.firstline_match(p_owner uuid, p_message text)
 RETURNS TABLE(load_id uuid, operator_id uuid, load_number text, invoice_number text, revision integer, source_revision integer, sent_reference text, invoiced_at timestamp with time zone, received_at timestamp with time zone, exact_parent boolean, exact_load boolean, auth_pass boolean, already_ack boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with e as (
  select * from rr_dispatch_private.firstline_receipt_evidence where owner_id=p_owner and message_id=p_message and status='recognized'
 ), candidates as (
  select l.id,l.operator_id,l.load_number,b.invoice_number,b.revision,h.revision source_revision,h.sent_reference,b.invoiced_at,e.received_at,
   case when h.sent_reference=e.parent_id and e.subject not like 'Automatic reply: Invoice %' then true
        when e.submission_transport is not null then rr_dispatch_private.firstline_submission_matches(p_owner,p_message,l.id,h.revision)
        else false end exact_parent,coalesce(e.load_hint=l.load_number,false) exact_load,e.auth_pass,
   greatest(case when nullif(btrim(h.receipt_reference),'') is not null then h.received_at end,
      (select max(x.created_at) from public.rr_lease_audit_events x where x.entity_id=l.id and x.operator_id=l.operator_id
        and x.entity_type='load' and x.event_type='COMPANY_PACKET_RECEIVED'
        and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=h.revision::text)) ack_at,
   (select max(x.created_at) from public.rr_lease_audit_events x where x.entity_id=l.id and x.operator_id=l.operator_id
      and x.entity_type='load' and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
      and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=h.revision::text) dispute_at,
   count(*) over() n
  from e join rr_lease_private.current_company_billing b on b.carrier_user_id=p_owner and upper(b.invoice_number)=upper(e.invoice_number)
  join public.rr_lease_loads l on l.id=b.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
  join lateral (select h.* from rr_lease_private.company_billing_events h where h.load_id=b.load_id and h.carrier_user_id=p_owner
   and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents and h.invoiced_at=b.invoiced_at
   and h.source='outlook' and h.sent_reference is not null order by h.revision desc limit 1) h on true
  where b.status='invoiced' and b.source='outlook' and b.invoiced_at<=e.received_at and l.load_type='FREIGHT'
   and l.billing_channel='FIRSTLINE_FACTORED' and l.cancelled_at is null and l.status in ('delivered','closed')
   and coalesce(l.broker_rules->>'testOnly','false')<>'true' and l.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
   and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
   and not exists(select 1 from public.rr_lease_factoring f where f.load_id=l.id)
   and (e.load_hint is null or e.load_hint=l.load_number)
   and (select count(*) from rr_lease_private.current_company_billing z where z.carrier_user_id=p_owner and upper(z.invoice_number)=upper(e.invoice_number) and z.status in ('invoiced','paid'))=1
   and not exists(select 1 from public.rr_lease_factoring f join public.rr_lease_loads fl on fl.id=f.load_id join public.rr_lease_operators fo on fo.id=fl.operator_id and fo.carrier_user_id=p_owner where upper(f.invoice_no)=upper(e.invoice_number))
   and not exists(select 1 from public.rr_lease_factoring_events ev where ev.carrier_user_id=p_owner and ev.operator_id=l.operator_id and ev.load_id=l.id and ev.event_type='FUNDING' and ev.review_status='VERIFIED' and upper(ev.invoice_reference)=upper(b.invoice_number) and ev.amount_cents=b.amount_cents and ev.amount_cents>0 and ev.event_at<=clock_timestamp() and not exists(select 1 from public.rr_lease_factoring_events rev where rev.reverses_id=ev.id and rev.event_type='REVERSAL' and rev.review_status='VERIFIED'))
 )
 select c.id,c.operator_id,c.load_number,c.invoice_number,c.revision,c.source_revision,c.sent_reference,c.invoiced_at,c.received_at,
 c.exact_parent,c.exact_load,c.auth_pass,coalesce(c.ack_at>coalesce(c.dispute_at,'-infinity'::timestamptz),false)
 from candidates c where c.n=1
$function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.firstline_record(p_lease uuid, p_message text, p_evidence jsonb, p_error text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare proof jsonb:=p_evidence->'submission'; office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); e rr_dispatch_private.firstline_receipt_evidence;
begin
 if office is null then return false;end if;
 select * into e from rr_dispatch_private.firstline_receipt_evidence where owner_id=office and message_id=p_message and attempts<3 and (
   status='queued' or (status='recognized' and applied_at is null and submission_transport is null
    and auth_pass and parent_id is not null and next_attempt<=clock_timestamp()
    and exists(select 1 from rr_dispatch_private.firstline_receipt_control c where c.owner_id=office
               and c.auto_confirm_exact and received_at>=c.enabled_at))
  ) for update;
 if not found then return false;end if;
 if p_error is not null then
  if p_error!~'^[a-z0-9_]{1,60}$' then return false;end if;
  update rr_dispatch_private.firstline_receipt_evidence set attempts=attempts+1,next_attempt=clock_timestamp()+interval '30 minutes',
   status=case when status='recognized' then status when attempts>=2 then 'read_failed' else 'queued' end where owner_id=office and message_id=p_message;
  return true;
 end if;
 if p_evidence is null or p_evidence='null'::jsonb then
  update rr_dispatch_private.firstline_receipt_evidence set status=case when status='recognized' then status else 'rejected' end,attempts=attempts+1,
   next_attempt=clock_timestamp()+interval '15 minutes' where owner_id=office and message_id=p_message;return true;
 end if;
 if jsonb_typeof(p_evidence) is distinct from 'object' or octet_length(p_evidence::text)>12000
  or p_evidence->>'format' is distinct from 'firstline_ack_v1'
  or p_evidence->>'invoiceNumber' is distinct from e.invoice_number or p_evidence->>'subject' is distinct from e.subject
  or (p_evidence->>'receivedAt')::timestamptz is distinct from e.received_at
  or p_evidence->>'receiptId' is null or length(p_evidence->>'receiptId') not between 5 and 992 or p_evidence->>'receiptId' !~ '^<[^<>[:space:][:cntrl:]]+>$'
  or (p_evidence->>'parentId' is not null and (length(p_evidence->>'parentId') not between 5 and 992 or p_evidence->>'parentId' !~ '^<[^<>[:space:][:cntrl:]]+>$'))
  or (p_evidence->>'loadHint') is distinct from (case
       when e.subject like 'Automatic reply: Invoice %' then substr(rr_dispatch_private.firstline_subject(e.subject),5)
       else (regexp_match(e.subject,' [|] Load ([A-Za-z0-9._/-]{1,60})$'))[1] end)
  or jsonb_typeof(p_evidence->'authPass') is distinct from 'boolean'
  or (p_evidence->>'webLink' is not null and (length(p_evidence->>'webLink')>3000 or p_evidence->>'webLink' !~ '^https://outlook[.](live[.]com|office[.]com|office365[.]com)/'))
 then return false;end if;
 -- A second read may fill in a missing original. Never replace a
 -- recognized acknowledgment with a different receipt or different parent.
 if e.status='recognized' and (e.parent_id is distinct from p_evidence->>'parentId'
    or e.receipt_id is distinct from p_evidence->>'receiptId' or p_evidence->'authPass'<>'true'::jsonb) then
  update rr_dispatch_private.firstline_receipt_evidence set attempts=3 where owner_id=office and message_id=p_message;
  return true;
 end if;
 if proof is not null and proof<>'null'::jsonb then
  if jsonb_typeof(proof)<>'object' or p_evidence->>'parentId' is null
     or proof->>'parentId' is distinct from p_evidence->>'parentId'
     or coalesce(proof->>'transport','') not in ('domain','outlook')
     or coalesce(proof->>'packetSha256','')!~'^[0-9a-f]{64}$'
     or proof->>'rateSha256'!~'^[0-9a-f]{64}$'
     or coalesce(proof->>'sentAt','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
     or (proof->>'sentAt')::timestamptz>e.received_at then
    proof:=null;
  end if;
 end if;
 update rr_dispatch_private.firstline_receipt_evidence set status='recognized',attempts=attempts+1,
   recognized_at=coalesce(recognized_at,clock_timestamp()),next_attempt=clock_timestamp()+interval '15 minutes',
   submission_transport=proof->>'transport',submission_sent_at=(proof->>'sentAt')::timestamptz,
   submission_sha256=proof->>'packetSha256',submission_rate_sha256=proof->>'rateSha256',
   parent_id=p_evidence->>'parentId',receipt_id=p_evidence->>'receiptId',load_hint=p_evidence->>'loadHint',
   auth_pass=(p_evidence->>'authPass')::boolean,web_link=p_evidence->>'webLink'
 where owner_id=office and message_id=p_message;
 perform rr_dispatch_private.firstline_promote(office,p_message);
 return true;
end $function$;

commit;
