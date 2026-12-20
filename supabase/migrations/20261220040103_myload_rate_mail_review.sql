-- Change the owner projection only. No historical upload, filing, approval,
-- dispatch, billing, driver or load record is rewritten.
create or replace function rr_dispatch_private.myload_mail_class(f rr_dispatch_private.rate_mail_files)
returns text language sql stable security invoker set search_path='' as $class$
 with source as (
   select m.sender,m.subject, substring(($1).name from '^Carrier Info Sheet PO ([0-9]{5,12})[.]pdf$') as po
   from rr_dispatch_private.rate_mail_messages m
   where m.owner_id=($1).owner_id and m.message_id=($1).message_id
 )
 select case
   when ($1).filed_document_id is not null then 'filed'
   when ($1).name ~* '^Carrier[ _-]+Info[ _-]+Sheet([ _-].*)?[.]pdf$' then
     case when rr_dispatch_private.iel_paired_driver_sheet($1) or exists(
       -- A reply with the original info sheet can be paired only with its
       -- own previously filed, matching rate attachment on the SAME message.
       select 1 from source s
       join rr_dispatch_private.rate_mail_files r on r.owner_id=($1).owner_id and r.message_id=($1).message_id
         and r.name='Carrier_RateCon_PO_'||s.po||'.pdf' and r.id<>($1).id
       join public.rr_lease_documents d on d.id=r.filed_document_id and d.sha256=r.sha256
         and d.kind='ratecon' and d.is_current and d.is_ready
       join public.rr_lease_loads l on l.id=d.load_id and l.load_number=s.po and l.cancelled_at is null
         and l.status in ('assigned','picked_up','delivered','closed') and l.load_type='FREIGHT'
         and coalesce(l.broker_rules->>'testOnly','false')<>'true'
       join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=r.owner_id and o.company_archived_at is null
       where lower(s.sender) ~ '^[^@[:space:]]+@intxlog[.]com$' and s.po is not null
         and s.subject ~* ('(^|[^a-z0-9])IEL PO '||s.po||' - Rate Confirmation (Ready|Signed)$')
         and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
         and not exists(select 1 from rr_dispatch_private.rate_mail_files alt where alt.owner_id=r.owner_id
           and alt.message_id=r.message_id and alt.id<>r.id and alt.name ~* '^Carrier_RateCon_PO_')
     ) then 'supporting' else 'sheet_review' end
   when ($1).sha256 ~ '^[0-9a-f]{64}$' and exists(
     -- Only a single exact approval for this owner can replace a prompt.
     -- Do not infer a match from a subject, load number or price alone.
     select 1 from rr_dispatch_private.rate_auto a
     join public.rr_lease_operators o on o.carrier_user_id=a.owner_id and o.company_archived_at is null
     join public.rr_lease_loads l on l.operator_id=o.id and l.load_number=a.extracted->>'loadNumber'
       and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed') and l.cancelled_at is null
       and l.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
       and coalesce(l.broker_rules->>'testOnly','false')<>'true'
       and lower(btrim(l.broker_name))=lower(btrim(a.extracted->>'broker'))
     join public.rr_lease_documents d on d.load_id=l.id and d.sha256=($1).sha256
       and d.kind='supporting' and d.is_ready and d.is_current
     join lateral (select rr_lease_private.lumper_current_approval(l.id) proof) c on true
     where a.owner_id=($1).owner_id and a.sha=($1).sha256 and a.state='review'
       and a.reason in ('existing_load','revised_or_cancelled')
       and a.extracted->>'gross_cents'=c.proof->>'total_cents'
       and c.proof->>'document_id'=d.id::text and c.proof->>'sha256'=($1).sha256
       and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
       and not exists(select 1 from public.rr_lease_loads other join public.rr_lease_operators op on op.id=other.operator_id
         where op.carrier_user_id=a.owner_id and other.id<>l.id and lower(btrim(other.load_number))=lower(btrim(l.load_number)))
       and not exists(select 1 from public.rr_lease_documents d2 join public.rr_lease_loads l2 on l2.id=d2.load_id
         join public.rr_lease_operators o2 on o2.id=l2.operator_id and o2.carrier_user_id=a.owner_id
         where d2.sha256=($1).sha256 and d2.load_id<>l.id and d2.is_current and d2.is_ready)
       and (a.file_id=($1).id or exists(
         select 1 from source s join rr_dispatch_private.rate_mail_files first_file on first_file.id=a.file_id
           and first_file.owner_id=a.owner_id and first_file.sha256=a.sha and first_file.name=($1).name
         join rr_dispatch_private.rate_mail_messages prior on prior.owner_id=a.owner_id and prior.message_id=first_file.message_id
         where prior.subject=s.subject and prior.sender=s.sender
       ))
       and exists(select from source s where s.subject !~* '\m(cancelled|canceled|cancellation|void|unassigned)\M')
   ) then 'approved'
   else 'rate'
 end
$class$;
revoke all on function rr_dispatch_private.myload_mail_class(rr_dispatch_private.rate_mail_files) from public,anon,authenticated;

-- Avoid applying an outdated projection on top of a changed deployment.
do $guard$
begin
 if (select md5(prosrc) from pg_proc where oid='rr_dispatch_private.rate_mail_inbox()'::regprocedure)
       is distinct from '4e3b9feb14b56be0361c9b99841a2c8c' then raise exception 'Review incoming mail projection';end if;
end $guard$;
create or replace function rr_dispatch_private.rate_mail_inbox()
returns jsonb language plpgsql security definer set search_path='' as $body$
declare office uuid:=rr_dispatch_private.layout_owner(false); out_ jsonb;
begin
 if office is null or office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
 with scoped as materialized (
   select f.id,f.name,f.byte_size as size,m.subject,m.sender,m.received_at as "receivedAt",
     a.state as "autoState",a.reason,a.extracted,rr_dispatch_private.myload_mail_class(f) as "mailClass"
   from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
   left join rr_dispatch_private.rate_auto a on a.owner_id=f.owner_id and a.file_id=f.id
   where f.owner_id=office and f.filed_document_id is null
 ), pending as (
   select * from scoped where "mailClass" in ('rate','sheet_review')
 ), files as (
   select * from pending order by ("autoState"='review' or "mailClass"='sheet_review') desc nulls last,
     "receivedAt" desc,id limit 50
 ), refs as (
   select id,name,size,subject,sender,"receivedAt","mailClass" from scoped where "mailClass"='supporting'
   order by "receivedAt" desc,id limit 50
 )
 select jsonb_build_object('files',coalesce((select jsonb_agg(to_jsonb(x)) from files x),'[]'::jsonb),
   'supporting',coalesce((select jsonb_agg(to_jsonb(x)) from refs x),'[]'::jsonb),
   'pendingMessages',(select count(*) from rr_dispatch_private.rate_mail_messages where owner_id=office and scanned_at is null),
   'total',(select count(*) from pending),
   'reviewCount',(select count(*) from pending where "autoState"='review' or "mailClass"='sheet_review'),
   'enabled',coalesce(rr_dispatch_private.broker_watch_owner()=office,false)) into out_;
 return out_;
end $body$;

-- Keep the same caller checks and grant lists. Stale clients cannot obtain
-- an already approved PDF via the assignment path, and the automatic reader
-- cannot claim an info sheet even before it has been paired.
do $patch$
declare x record; body text;
begin
 for x in select * from (values
 ('rr_dispatch_private.rate_mail_file_context(uuid,uuid)'::regprocedure,'90e6d4dcecbb295d695bc36f04807cd8',
   $a$when f.filed_document_id is null then 'pending'$a$,
   $b$when f.filed_document_id is null and rr_dispatch_private.myload_mail_class(f)<>'approved' then 'pending'$b$),
 ('public.rr_rate_auto_claim(uuid)'::regprocedure,'b73e206dd46a887a2299ea52da2bf19c',
   $a$and not rr_dispatch_private.iel_paired_driver_sheet(x)$a$,
   $b$and rr_dispatch_private.myload_mail_class(x)='rate'$b$),
 ('rr_ai_private.ops_status()'::regprocedure,'fd8a4ad9829a6aa06029809427949c5c',
   $a$'pendingRatePDFs',(select count(*) from rr_dispatch_private.rate_mail_files where owner_id=office and filed_document_id is null)$a$,
   $b$'pendingRatePDFs',(select count(*) from rr_dispatch_private.rate_mail_files f where f.owner_id=office and f.filed_document_id is null and rr_dispatch_private.myload_mail_class(f) in ('rate','sheet_review'))$b$)
 ) as v(fn,expected,oldtxt,newtxt) loop
   if (select md5(prosrc) from pg_proc where oid=x.fn) is distinct from x.expected then raise exception 'Updated upstream definition of %',x.fn;end if;
   body:=pg_get_functiondef(x.fn);
   if position(x.oldtxt in body)=0 then raise exception 'Missing intake hook on %',x.fn;end if;
   execute replace(body,x.oldtxt,x.newtxt);
 end loop;
end $patch$;
notify pgrst,'reload schema';
