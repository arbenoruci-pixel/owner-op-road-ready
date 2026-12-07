// Offline, disposable PostgreSQL. Use real staging, RLS, download and original
// storage functions with synthetic users, a generated PDF and no network.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';

const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const exec=sql=>pg.exec(sql);
const value=async (expr,args=[])=>Object.values((await pg.query('select '+expr,args)).rows[0])[0];
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
function section(sql,from,to,include=false){
  const start=sql.indexOf(from),end=sql.indexOf(to,start);
  assert.ok(start>=0&&end>start,from);
  return sql.slice(start,end+(include?to.length:0));
}
const fn=(sql,name)=>section(sql,'function '+name+'(','$$;',true).replace(/^function /,'create function ');
const [owner,admin,outsider,driver,other,office,operator,alternate,archived,foreign]=Array.from({length:10},()=>randomUUID());
const as=id=>exec("reset role; set role authenticated; set app.uid='"+id+"'");
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const pdf=await PDFDocument.create();
pdf.addPage().drawText('Synthetic rate confirmation 00142. Carrier pay $1,250.00');
pdf.setSubject('Multi-chunk original fixture. '.repeat(1900));
const bytes=Buffer.from(await pdf.save({useObjectStreams:false}));
assert.ok(bytes.length>2*49152);
const sha=digest(bytes);
const fields={
  gross_cents:125000,pickup_address:'1 Fixture St, Test, IL 60001',delivery_address:'2 Fixture St, Test, OH 43001',
  pickup_number:'PU-0123',delivery_number:'D-0123',reefer_instructions:'Dry',
  pickup_at:'2026-12-10T11:00:00-06:00',pickup_timezone:'America/Chicago',
  delivery_at:'2026-12-11T12:00:00-05:00',delivery_timezone:'America/New_York',
  steps:[{title:'Pickup',detail:'Bring pickup number'},{title:'Delivery',detail:'Get signed receipt'}],
  accessorials:{detention:false,layover:false,lumper:true},broker_rules:{tracking:'Review before pickup'}
};
const assign=({op=operator,broker='Fixture Broker',number='00142',review=fields,name='signed.pdf',
  data=bytes,hash=digest(data),base64=data.toString('base64')}={})=>
  value('public.rr_company_assign_ratecon($1,$2,$3,$4,$5,$6,$7)',[op,broker,number,review,name,hash,base64]);
const download=(documentId,index)=>value('public.rr_lease_download_chunk($1,$2)',[documentId,index]);
const count=table=>value('count(*)::int from '+table);
const workspace=await read('20261126073000_leased_operator_workspace');
const mail=await read('20261126111000_lease_mail_workflow');
const guard=await read('20261126161056_rr_phase1_audit_remediation_phone_pod_invoice_gross_no_truncate');
const finance=await read('20261126153849_rr_phase1_financial_ledger_security_foundation');
const source=await read('20261126154155_rr_phase1_financial_source_integrity_and_receipt_proof');
const evidence=await read('20261126153937_rr_phase1_ledger_backfill_and_authoritative_settlement');
const staging=await read('20261126184000_rr_phase1_step2b_atomic_intake');
const members=await read('20261206021000_company_admin_membership');
const access=await read('20261206022000_company_admin_access');
const alerts=await read('20261126202513_rr_load_assignment_alerts');
const notices=await read('20261128063500_rr_driver_notice_push');
const tables=['public.rr_lease_loads','public.rr_lease_documents','rr_lease_private.document_chunks','public.rr_lease_mail_events',
  'rr_lease_private.load_push_queue'];
try{
  await exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; grant usage on schema auth to authenticated;
    create table auth.users (id uuid primary key,email text,email_confirmed_at timestamptz default now(),is_anonymous boolean default false);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    ${section(workspace,'create schema rr_lease_private;','insert into storage.buckets')}
    ${section(workspace,'create function public.rr_lease_put_chunk','alter table public.rr_lease_cost_reviews enable')}
    ${section(await read('20261126130000_lease_carrier_workspace'),'alter table public.rr_lease_operators','-- The owner')}
    alter table public.rr_lease_operators add column company_archived_at timestamptz;
    ${section(finance,'alter table public.rr_lease_operators add constraint rr_phase1_operator_share_range','-- Email signals')}
    alter table public.rr_lease_loads add column broker_rules jsonb default '{}',add column final_pod_id uuid,add column actual_delivery_date date;
    ${section(source,'create function rr_lease_private.phase1_amazon_broker_channel','create function rr_lease_private.phase1_amazon_import_normalize')}
    ${section(mail,'create table public.rr_lease_mail_events (','-- p_fields carries')}
    ${section(guard,'alter table public.rr_lease_mail_events add column uploaded_by','comment on table')}
    alter table public.rr_lease_mail_events add column rejected_at timestamptz;
    create table public.rr_lease_ledger_entries(load_id uuid,source_kind text,status text,source_id uuid,settlement_id uuid);
    create table rr_lease_private.pod_workflow_carriers(carrier_user_id uuid);
    create table rr_lease_private.pod_invoice_drafts(load_id uuid,delivery_total int,updated_at timestamptz);
    create table rr_lease_private.current_company_billing(load_id uuid,status text,carrier_user_id uuid,invoice_number text,amount_cents bigint,actor uuid);
    create table rr_lease_private.invoice_requests(load_id uuid,status text);
    create table rr_lease_private.company_packet_attempts(load_id uuid,owner_id uuid,invoice_number text,status text);
    create table rr_lease_private.step3_decisions(carrier_user_id uuid,kind text,entity_id uuid,payload jsonb,reason text,primary key(carrier_user_id,kind,entity_id));
    create table rr_lease_private.step2c_mail_sources(carrier_user_id uuid,archive_id uuid,source_ref text,attachment_ref text);
    create table rr_lease_private.step2c_archives(id uuid,carrier_user_id uuid,sha256 text);
    create table rr_lease_private.intake_review(carrier_user_id uuid,source_ref text,attachment_ref text,resolved_at timestamptz);
    ${section(evidence,'create function rr_lease_private.phase1_sync_load','create function rr_lease_private.phase1_sync_adjustment')}
    ${fn(evidence,'rr_lease_private.phase1_evidence_sync')}
    create trigger sync_original after update of is_ready,is_current on public.rr_lease_documents
      for each row execute function rr_lease_private.phase1_evidence_sync();
    create trigger sync_evidence after insert or update on public.rr_lease_mail_events
      for each row execute function rr_lease_private.phase1_evidence_sync();
    ${section(staging,'create function rr_lease_private.step2b_prepare_itemized','create function public.rr_lease_step2b_owner_inbox')}
    ${fn(await read('20261126195500_rr_phase1_step2c_mail_and_assignment'),'rr_lease_private.step2c_lock_carrier')}
    ${section(members,'create table rr_lease_private.company_admin_memberships','create function public.rr_company_my_offices')}
    ${section(access,'alter policy rr_operator_read','-- Personal digital wallet')}
    ${section(access,'alter policy rr_load_read','alter policy rr_lease_own_expenses_read')}
    ${section(access,'create function pg_temp.company_predicate','-- Opening the personal')}
    ${section(access,"select pg_temp.company_predicate(\n  'public.rr_lease_download_chunk",";",true)}
    ${section(alerts,'create table rr_lease_private.load_push_devices','create function public.rr_load_push_subscribe')}
    ${section(notices,'alter table rr_lease_private.load_push_devices','alter table rr_lease_private.load_push_queue')}
    ${fn(notices,'rr_lease_private.queue_load_push')}
    ${section(alerts,'create trigger rr_load_assignment_alert','do $$ begin')}
    insert into auth.users(id,email) select id,id::text||'@example.test' from unnest(array[
      '${owner}','${admin}','${outsider}','${driver}','${other}']::uuid[]) id;
    insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name,workspace_kind,share_bps,company_archived_at)
      values ('${office}','${owner}',null,'Office','Owner','carrier',10000,null),
        ('${operator}','${owner}','${driver}','Alpha','First','leased',9200,null),
        ('${alternate}','${owner}','${other}','Beta','Second','leased',9000,null),
        ('${archived}','${owner}','${admin}','Archive','Inactive','leased',9200,now()),
        ('${foreign}','${outsider}',null,'Other Office','Owner','carrier',10000,null);
    insert into rr_lease_private.load_push_devices(operator_id,driver_id,endpoint,p256dh,auth_key,loads_enabled)
      values ('${operator}','${driver}','alpha','synthetic','synthetic',true),
        ('${operator}','${driver}','disabled','synthetic','synthetic',false),
        ('${alternate}','${other}','beta','synthetic','synthetic',true);
    insert into rr_lease_private.company_admin_memberships(owner_id,member_id,email,status,created_by,accepted_at)
      values ('${owner}','${admin}','${admin}@example.test','active','${owner}',now());
    insert into rr_lease_private.pod_workflow_carriers values ('${owner}');
  `);
  await exec(await read('20261202120300_assigned_broker_contact'));
  await exec(await read('20261206234500_company_invoice_review'));
  await exec(await read('20261207020000_company_attach_ratecon'));
  await exec(await read('20261207040000_invoice_rate_owner_scope'));
  await exec(await read('20261207052952_company_rate_dispatch'));
  const approval=await value("pg_get_functiondef('public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)'::regprocedure)");
  for(const source of ['invoice','dispatch']) assert.ok(approval.includes("m.message_id='myload:"+source+":'||d.id::text"));
  const signature='public.rr_company_assign_ratecon(uuid,text,text,jsonb,text,text,text)';
  for(const role of ['anon','service_role','authenticated'])
    assert.equal(await value("has_function_privilege($1,$2,'execute')",[role,signature]),role==='authenticated');
  for(const actor of [driver,other,outsider,'']){
    await as(actor);
    await assert.rejects(()=>assign(),{code:'42501'});
  }
  await as(owner);
  for(const op of [foreign,archived,randomUUID()])
    await assert.rejects(()=>assign({op}),{code:'42501'});
  for(const invalid of [{number:''},{broker:''},{broker:'Amazon Relay'},{name:'../signed.pdf'},{name:'rate.png'},{hash:'0'.repeat(64)},
    {base64:'%invalid'},{data:Buffer.from('not a PDF')},{data:bytes.subarray(0,-30)},
    ...[{gross_cents:0},{steps:[]},{pickup_address:''},{accessorials:{}},{pickup_timezone:'Unknown/Time'},
      {delivery_at:'2026-12-09T12:00:00-05:00'},
      {steps:[{...fields.steps[0],kind:'pickup',at:fields.pickup_at}]},
      {steps:[{...fields.steps[0],kind:'pickup',at:fields.delivery_at,zone:fields.delivery_timezone},
        {...fields.steps[1],kind:'delivery',at:fields.pickup_at,zone:fields.pickup_timezone}]},
      {verified_for_billing:true}].map(change=>({review:{...fields,...change}}))]){
    await assert.rejects(()=>assign(invalid),err=>['22023','22P02'].includes(err.code));
  }
  await exec('reset role');
  for(const table of tables) assert.equal(await count(table),0,table);
  const archive=randomUUID();
  await exec(`insert into rr_lease_private.step2c_archives values ('${archive}','${owner}','${sha}');
    insert into rr_lease_private.step2c_mail_sources values ('${owner}','${archive}','source','part');
    insert into rr_lease_private.intake_review values ('${owner}','source','part',null);`);
  await as(owner);
  await assert.rejects(()=>assign(),/intake/i);
  await exec('reset role; update rr_lease_private.intake_review set resolved_at=now()');
  // Interrupt the commit after storing the original. No staged load, bytes,
  // evidence, or idempotency reservation may survive the failure.
  await exec(`create function public.reject_dispatch() returns trigger language plpgsql as $$
    begin raise exception 'synthetic evidence failure'; end $$;
    create trigger stop_dispatch after insert on public.rr_lease_mail_events
      for each row execute function public.reject_dispatch();`);
  await as(owner);
  await assert.rejects(()=>assign(),/synthetic evidence failure/);
  await exec('reset role; drop trigger stop_dispatch on public.rr_lease_mail_events');
  for(const table of tables) assert.equal(await count(table),0,table);
  await as(owner);
  const assigned=await assign();
  const {loadId,documentId}=assigned;
  assert.ok(loadId&&documentId);
  assert.deepEqual(assigned,{loadId,documentId,operatorId:operator,loadNumber:'00142',sha256:sha,status:'assigned',replay:false});
  assert.deepEqual(await assign(),{...assigned,replay:true});
  for(const collision of [{op:alternate},{number:'00143'},{broker:'Other Broker'},{review:{...fields,gross_cents:90000}},
    {op:alternate,broker:'fixture broker',data:Buffer.concat([bytes,Buffer.from('\n')])}]){
    await assert.rejects(()=>assign(collision),err=>['23505','22023','40001'].includes(err.code));
  }
  for(const actor of [other,outsider,'']){
    await as(actor);
    for(const table of tables.slice(0,2)) assert.equal(await count(table),0,table);
    await assert.rejects(()=>download(documentId,0),{code:'42501'});
  }
  await as(driver);
  assert.equal(await value(`operator_id=$1 and status='assigned' and broker_name='Fixture Broker' and load_number='00142'
    and gross_cents=125000 and share_bps=9200 and ledger_mode='ITEMIZED' and settlement_id is null
    and pickup_address=$3 and delivery_address=$4 and pickup_number='PU-0123' and delivery_number='D-0123'
    and pickup_at=$5::timestamptz and delivery_at=$6::timestamptz and pickup_timezone='America/Chicago'
    and delivery_timezone='America/New_York' and steps=$7::jsonb and broker_rules=$8::jsonb
    from public.rr_lease_loads where id=$2`,[operator,loadId,fields.pickup_address,fields.delivery_address,fields.pickup_at,
    fields.delivery_at,JSON.stringify(fields.steps),fields.broker_rules]),true);
  assert.equal(await value(`is_ready and is_current and operator_visible and kind='ratecon' and sha256=$2
    and file_name='signed.pdf' and byte_size=$3 and load_id=$4 from public.rr_lease_documents where id=$1`,
    [documentId,sha,bytes.length,loadId]),true);
  const parts=[];
  for(let i=0;i<Math.ceil(bytes.length/49152);i++) parts.push(Buffer.from(await download(documentId,i),'base64'));
  assert.deepEqual(Buffer.concat(parts),bytes);
  await exec('reset role');
  for(const table of tables) assert.equal(await count(table),table.endsWith('document_chunks')?parts.length:1,table);
  assert.equal(await value(`not verified_for_billing and source_kind='owner_upload' and sender_email is null
    and message_id='myload:dispatch:'||document_id::text and approved_by is null and carrier_user_id=$1 and sha256=$2 and load_id=$3
    from public.rr_lease_mail_events where document_id=$4`,[owner,sha,loadId,documentId]),true);
  assert.equal(await value(`d.endpoint from rr_lease_private.load_push_queue q
    join rr_lease_private.load_push_devices d on d.id=q.device_id where q.load_id=$1`,[loadId]),'alpha');

  // No reassignment or stale replay when dispatch has already been edited.
  await exec(`update public.rr_lease_loads set delivery_number='Revised' where id='${loadId}'`);
  await as(owner);
  await assert.rejects(()=>assign(),{code:'23505'});
  assert.equal(await value('delivery_number from public.rr_lease_loads where id=$1',[loadId]),'Revised');
  await as(admin);
  await assert.rejects(()=>assign({op:foreign}),{code:'42501'});
  const second={op:alternate,number:'00143',data:Buffer.concat([bytes,Buffer.from('\n')]),
    review:{...fields,steps:[...fields.steps,{title:'Broker contact',detail:'Dispatch',brokerEmail:'desk@example.test'}],
      accessorials:{detention:false,layover:false,lumper:false}}};
  const sent=await assign(second);
  assert.equal(sent.replay,false);
  assert.deepEqual(await assign(second),{...sent,replay:true});
  assert.equal(await value(`broker_rules->>'brokerEmail'='desk@example.test' and ledger_mode='LEGACY_TOTAL'
    and operator_id=$2 and share_bps=9000 from public.rr_lease_loads where id=$1`,[sent.loadId,alternate]),true);
  await as(driver);
  await assert.rejects(()=>download(sent.documentId,0),{code:'42501'});
  await as(other);
  assert.equal(await count('public.rr_lease_loads'),1);
  assert.equal(await download(sent.documentId,0),second.data.subarray(0,49152).toString('base64'));
  await exec(`reset role; update rr_lease_private.company_admin_memberships
    set status='revoked',revoked_at=now(),revoked_by='${owner}' where member_id='${admin}'`);
  await as(admin);
  await assert.rejects(()=>assign(second),{code:'42501'});
  await assert.rejects(()=>download(sent.documentId,0),{code:'42501'});
  await exec('reset role');
  await as(owner);
  const own=await assign({op:office,number:'00144',data:Buffer.concat([bytes,Buffer.from('\n\n')])});
  assert.equal(own.operatorId,office);
  assert.equal(await value('share_bps from public.rr_lease_loads where id=$1',[own.loadId]),10000);
  await as(driver);
  await assert.rejects(()=>download(own.documentId,0),{code:'42501'});
  await exec('reset role');
  assert.equal(await count('rr_lease_private.load_push_queue'),2);
  assert.equal(await value(`count(*)::int from public.rr_lease_mail_events where not verified_for_billing
    and approved_by is null and carrier_user_id=$1`,[owner]),3);
  for(const table of ['public.rr_lease_settlements','public.rr_lease_ledger_entries','public.rr_lease_factoring',
    'rr_lease_private.current_company_billing','rr_lease_private.company_packet_attempts','rr_lease_private.invoice_requests',
    'rr_lease_private.step3_decisions']) assert.equal(await count(table),0,table);
  console.log('Passed offline rate dispatch, scoped PDF downloads, admin revocation, pending intake, alert queue, retry, rollback and billing isolation.');
}finally{await pg.close();}
