// Run in a disposable PostgreSQL WASM instance with @electric-sql/pglite.
// No real account data, provider calls, or database connection are used.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const extract=async(name,fn)=>{
  const sql=await read(name),start=sql.indexOf('create function '+fn+'(');
  assert.ok(start>=0,fn);
  return sql.slice(start,sql.indexOf('$$;',start)+3);
};
const [owner,driver,outsider,office,operator,trip,rate,p1,p2,p3]=Array.from({length:10},()=>randomUUID());
const run=sql=>pg.exec(sql);
const value=async sql=>Object.values((await pg.query(sql)).rows[0])[0];
const as=actor=>run("reset role; set role authenticated; set app.uid='"+actor+"'");
const check=async sql=>assert.equal(await value(sql),true);
const bad=async (sql,pattern)=>assert.rejects(()=>value(sql),pattern);
const rateCall=(amount=350000,total=2,sha='a')=>"select public.rr_company_confirm_rate('"+trip+"','"+rate+"',repeat('"+sha+"',64),"+amount+","+total+")";
const pod=(id,n,previous=null)=>"select public.rr_company_confirm_pod('"+trip+"','"+id+"',repeat('"+(id===p1?'b':id===p2?'c':'d')+"',64),"+n+",2,"+(previous?"'"+previous+"'":"null")+")";
try{
  await run(`
  create role authenticated; create role anon; create role service_role;
  create schema auth; create schema rr_lease_private;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
  create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,workspace_kind text,company_archived_at timestamptz);
  create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text,
    gross_cents bigint,status text,load_type text default 'FREIGHT',billing_channel text default 'FIRSTLINE_FACTORED',cancelled_at timestamptz,
    pickup_address text,pickup_at timestamptz,pickup_timezone text,pickup_number text,delivery_address text,delivery_at timestamptz,
    delivery_timezone text,delivery_number text,steps jsonb,final_pod_id uuid,settlement_id uuid);
  create table public.rr_lease_settlements(id uuid,status text);
  create table public.rr_lease_factoring(load_id uuid);
  create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,is_ready boolean,is_current boolean,sha256 text);
  create table public.rr_lease_mail_events(id uuid default gen_random_uuid(),load_id uuid,carrier_user_id uuid,document_id uuid,sha256 text,source_kind text,
    verified_for_billing boolean default false,approved_by uuid,approved_at timestamptz,approval_reason text,rejected_at timestamptz,evidence text,message_id text,sender_email text);
  create table public.rr_lease_ledger_entries(load_id uuid,source_kind text,status text);
  create table rr_lease_private.pod_workflow_carriers(carrier_user_id uuid);
  create table rr_lease_private.pod_invoice_drafts(load_id uuid,delivery_total int,updated_at timestamptz);
  create table rr_lease_private.current_company_billing(load_id uuid,status text);
  create table rr_lease_private.invoice_requests(load_id uuid,status text);
  create table rr_lease_private.driver_stop_pods(load_id uuid,document_id uuid,stop_key text);
  create table rr_lease_private.pod_mail_outbox(load_id uuid,carrier_user_id uuid,document_id uuid,addendum boolean,assigned_upload boolean);
  create table rr_lease_private.pod_delivery_links(load_id uuid,delivery int,revision int,document_id uuid,decided_by uuid,primary key(load_id,delivery,revision));
  create table rr_lease_private.step2b_pod_decisions(document_id uuid primary key,carrier_user_id uuid,decision text,set_as_final boolean,reason text);
  create table rr_lease_private.step3_decisions(carrier_user_id uuid,kind text,entity_id uuid,payload jsonb,reason text,primary key(carrier_user_id,kind,entity_id));
  create table rr_lease_private.step2c_mail_sources(carrier_user_id uuid,archive_id uuid,source_ref text,attachment_ref text);
  create table rr_lease_private.step2c_archives(id uuid,carrier_user_id uuid,sha256 text);
  create table rr_lease_private.intake_review(carrier_user_id uuid,source_ref text,attachment_ref text,resolved_at timestamptz);
  create function rr_lease_private.phase1_load_eligible(uuid) returns boolean language sql as $$ select false $$;
  ${await extract('20261126073000_leased_operator_workspace','public.rr_lease_original_ready')}
  ${await extract('20261126173000_rr_phase1_step2a_driver_pod_replacement','rr_lease_private.step2a_assert_pod_review_open')}
  ${await extract('20261126184000_rr_phase1_step2b_atomic_intake','public.rr_lease_step2b_review_pod')}
  ${await extract('20261126195000_rr_phase1_step2c_report_archive','rr_lease_private.step2c_lock_carrier')}
  ${await extract('20261126200000_rr_phase1_step3_financial_bridge','rr_lease_private.step3_decide')}
  ${await extract('20261127012000_pod_invoice_workflow','public.rr_lease_pod_cover_delivery')}
  ${await extract('20261128192000_driver_route_stops','rr_lease_private.route_stops')}
  insert into public.rr_lease_operators values('${office}','${owner}','carrier',null),('${operator}','${owner}','leased',null),(gen_random_uuid(),'${outsider}','carrier',null);
  insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,status,gross_cents,pickup_address,delivery_address,steps)
    values('${trip}','${operator}','DEMO42','Broker','assigned',350000,'Start','Finish','[{"kind":"delivery","address":"Drop A"},{"kind":"delivery","address":"Finish"}]');
  insert into public.rr_lease_documents values ('${rate}','${trip}','ratecon',true,true,repeat('a',64)),('${p1}','${trip}','pod',true,true,repeat('b',64)),
    ('${p2}','${trip}','pod',true,true,repeat('c',64)),('${p3}','${trip}','pod',true,true,repeat('d',64));
  insert into public.rr_lease_mail_events(load_id,carrier_user_id,document_id,sha256,source_kind,evidence,message_id)
    select load_id,'${owner}',id,sha256,case when kind='pod' then 'driver_upload' else 'owner_upload' end,'Filed original','chat:demo'
      from public.rr_lease_documents;
  insert into rr_lease_private.pod_workflow_carriers values('${owner}');
  insert into rr_lease_private.pod_invoice_drafts(load_id) values('${trip}');
  insert into rr_lease_private.pod_mail_outbox select load_id,'${owner}',id,false,true from public.rr_lease_documents where kind='pod';
  insert into rr_lease_private.driver_stop_pods select l.id,'${p1}',s->>'key' from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
    where s->>'kind'='delivery' and s->>'number'='1';
  `);
  await run(await read('20261206234500_company_invoice_review'));
  await check("select not has_function_privilege('anon','public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)','execute')");
  await check("select not has_function_privilege('authenticated','rr_lease_private.company_review_trip(uuid,integer)','execute')");
  for(const actor of [driver,outsider]){
    await as(actor);
    await bad(rateCall(),/carrier/i);await bad(pod(p1,1),/carrier/i);
  }
  await as(owner);
  await bad(rateCall(100),/current rate/);
  await bad(rateCall(350000,3),/delivery count/);
  await bad(rateCall(350000,2,'c'),/Intake/);
  await check(rateCall()); await check(rateCall());
  await bad(pod(p1,2),/another delivery/);
  await check(pod(p1,1));await check(pod(p1,1));
  await bad(pod(p2,2,p3),/changed/);
  await run('reset role');
  await check('select final_pod_id is null and gross_cents=350000 from public.rr_lease_loads');
  await check('select count(*)=1 from rr_lease_private.step2b_pod_decisions');
  await check('select count(*)=1 from rr_lease_private.step3_decisions');
  await check('select count(*)=1 from rr_lease_private.pod_delivery_links');
  await run("update rr_lease_private.pod_mail_outbox set addendum=true where document_id='"+p3+"'");
  await as(owner);
  await bad(pod(p3,2),/current driver POD/);
  await check(pod(p2,2));await check(pod(p2,2));
  await run('reset role');
  await check("select final_pod_id='"+p2+"' and settlement_id is null and status='assigned' from public.rr_lease_loads");
  await check('select count(*)=2 from rr_lease_private.pod_delivery_links');
  await run("insert into rr_lease_private.current_company_billing values('"+trip+"','invoiced')");
  await as(owner);
  await bad(rateCall(),/Billing changed/);await bad(pod(p1,1),/Billing changed/);
  await run(`reset role;
    delete from rr_lease_private.current_company_billing;
    alter table public.rr_lease_loads add column actual_delivery_date date,add column updated_at timestamptz default now();
    alter table public.rr_lease_operators add column driver_name text;
    alter table public.rr_lease_factoring add column invoice_no text,add column amount_cents bigint,add column status text;
    alter table public.rr_lease_documents add column file_name text default 'Original.pdf',add column created_at timestamptz default now();
    alter table rr_lease_private.pod_invoice_drafts add column id uuid default gen_random_uuid(),add column received_at timestamptz default now();
    alter table rr_lease_private.pod_mail_outbox add column status text default 'accepted',add column received_at timestamptz default now(),add column reason text,add column changed_at timestamptz default now();
    create table rr_lease_private.pod_addenda(document_id uuid,load_id uuid,file_name text,sha256 text);
  `);
  await run(await read('20261217220100_office_pod_invoice_review'));
  const officePod=randomUUID();
  await run(`insert into public.rr_lease_documents(id,load_id,kind,is_ready,is_current,sha256)
    values('${officePod}','${trip}','pod',true,true,repeat('e',64))`);
  const officeCall=(sha='e',previous=p1)=>`select public.rr_company_confirm_office_pod('${trip}','${officePod}',repeat('${sha}',64),1,2,'${previous}')`;
  for(const actor of [driver,outsider]){await as(actor);await bad(officeCall(),/carrier/i);}
  await as(owner);await bad(officeCall('a'),/original/);await bad(officeCall('e',p2),/changed/);
  await run('reset role');await check(`select count(*)=0 from public.rr_lease_mail_events where document_id='${officePod}'`);
  await as(owner);await check(officeCall());
  await run('reset role');
  const view=await value(`select rr_lease_private.packet_draft('${owner}',null,1,'${trip}')`);
  assert.equal(view[0].notifications.filter(n=>n.document_id===officePod).length,1);
  assert.equal(view[0].notifications.find(n=>n.document_id===officePod).review_status,'APPROVED');
  await check(`select count(*)=0 from rr_lease_private.pod_mail_outbox where document_id='${officePod}'`);
  await run(`alter table public.rr_lease_documents add column mime_type text default 'application/pdf';
    alter table public.rr_lease_mail_events add column rejected_by uuid,add column rejection_reason text;`);
  await run(await extract('20261126173000_rr_phase1_step2a_driver_pod_replacement','public.rr_lease_reject_driver_pod'));
  await run(await read('20261218162755_office_pod_supporting_photos'));
  // The existing owner-upload provenance previously chose the driver-only RPC.
  const imported=randomUUID(), photo=randomUUID();
  await run(`insert into public.rr_lease_documents(id,load_id,kind,is_ready,is_current,sha256,mime_type)
    values('${imported}','${trip}','pod',true,true,repeat('f',64),'application/pdf'),
      ('${photo}','${trip}','pod',true,true,repeat('1',64),'image/jpeg');
    insert into public.rr_lease_mail_events(load_id,carrier_user_id,document_id,sha256,source_kind,evidence,message_id)
      values('${trip}','${owner}','${imported}',repeat('f',64),'owner_upload','Original office evidence','owner:original'),
        ('${trip}','${owner}','${photo}',repeat('1',64),'driver_upload','Original cargo image','phone:original');
    insert into rr_lease_private.pod_mail_outbox(load_id,carrier_user_id,document_id,addendum,assigned_upload)
      values('${trip}','${owner}','${photo}',false,true);`);
  const importedCall=(hash='f',previous=officePod)=>`select public.rr_company_confirm_office_pod('${trip}','${imported}',repeat('${hash}',64),1,2,'${previous}')`;
  for(const actor of [driver,outsider]){await as(actor);await bad(importedCall(),/carrier/i);}
  await as(owner);await bad(importedCall('a'),/original/);await bad(importedCall('f',p2),/changed/);
  await run('reset role');await check(`select not verified_for_billing from public.rr_lease_mail_events where document_id='${imported}'`);
  await as(owner);await check(importedCall());await check(importedCall('f',imported));
  await bad(`select public.rr_company_confirm_office_pod('${trip}','${p3}',repeat('d',64),1,2,'${imported}')`,/evidence review/);
  await run('reset role');
  await check(`select count(*)=1 and bool_and(message_id='owner:original' and source_kind='owner_upload' and verified_for_billing)
    from public.rr_lease_mail_events where document_id='${imported}'`);
  await check(`select evidence='Original office evidence' from public.rr_lease_mail_events where document_id='${imported}'`);
  await check(`select count(*)=0 from rr_lease_private.pod_mail_outbox where document_id='${imported}'`);
  const keep=(id=photo,hash='1')=>`select public.rr_company_file_supporting_photo('${trip}','${id}',repeat('${hash}',64),2)`;
  for(const actor of [driver,outsider]){await as(actor);await bad(keep(),/carrier/i);}
  await as(owner);await bad(keep(photo,'2'),/original photo/);
  await bad(keep(imported,'f'),/original photo/);
  await run(`reset role; update public.rr_lease_documents set mime_type='image/jpeg' where id='${p2}'`);
  await as(owner);await bad(keep(p2,'c'),/signed delivery proof/);
  await check(keep());await check(keep());
  await run('reset role');
  await check(`select not is_current and sha256=repeat('1',64) from public.rr_lease_documents where id='${photo}'`);
  await check(`select decision='REJECT' and not set_as_final from rr_lease_private.step2b_pod_decisions where document_id='${photo}'`);
  const photoView=(await value(`select rr_lease_private.packet_draft('${owner}',null,1,'${trip}')`))[0];
  const retained=photoView.notifications.find(n=>n.document_id===photo);
  assert.equal(retained.supporting_photo,true);assert.equal(retained.review_status,'REJECTED');assert.equal(retained.mime_type,'image/jpeg');
  assert.equal(photoView.deliveries.covered.some(p=>p.document_id===photo),false);
  await check("select not has_function_privilege('anon','public.rr_company_file_supporting_photo(uuid,uuid,text,integer)','execute')");
  await check("select not has_function_privilege('authenticated','rr_lease_private.packet_draft_before_supporting_photos(uuid,uuid,integer,uuid)','execute')");
  console.log('Passed invoice owner, provenance, stop, stale, atomic rollback, replay and billing checks.');
}finally{await pg.close();}
