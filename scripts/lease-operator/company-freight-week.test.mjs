// Run with a disposable PGlite instance. No live database, emails or payments.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
async function extract(name,fn){
  const sql=await read(name),start=sql.indexOf('create function '+fn+'(');
  assert.ok(start>=0,fn);
  return sql.slice(start,sql.indexOf('$$;',start)+3);
}
const [owner,driver,other,operator,relay,trip,second,active,settlement,doc,dup,proof,receipt]=Array.from({length:13},()=>randomUUID());
const run=sql=>pg.exec(sql);
const value=async(sql,args=[])=>Object.values((await pg.query(sql,args)).rows[0])[0];
const as=id=>run("reset role; set role authenticated; set app.uid='"+id+"'");
const admin=sql=>run('reset role;'+sql).then(()=>as(owner));
const week='2026-11-30',next='2026-12-07';
const fetchWeek=(date=week,id=operator)=>value('select public.rr_company_freight_week($1,$2)',[id,date]);
const save=(raw,extras=[],ins=null,eld=null)=>value('select public.rr_company_save_freight_week($1,$2,$3,$4,$5,$6,$7)',
  [raw.operator_id,raw.week_start,raw.revision,raw.source_hash,JSON.stringify(extras),ins,eld]);
try{
  await run(`
  create role authenticated;create role anon;create role service_role;
  create schema auth;create schema rr_lease_private;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
  create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,workspace_kind text,company_archived_at timestamptz,
    share_bps integer default 9200,driver_name text default 'Fixture driver',company_name text default 'Fixture company');
  create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text,
    gross_cents bigint,status text,load_type text default 'FREIGHT',billing_channel text default 'FIRSTLINE_FACTORED',cancelled_at timestamptz,
    pickup_address text,pickup_at timestamptz,pickup_timezone text,pickup_number text,delivery_address text,delivery_at timestamptz,
    delivery_timezone text,delivery_number text,steps jsonb,final_pod_id uuid,settlement_id uuid,actual_delivery_date date,ledger_mode text default 'LEGACY_TOTAL',
    share_bps int default 9200);
  create table public.rr_lease_settlements(id uuid,operator_id uuid,status text,week_start date);
  create table public.rr_lease_settlement_snapshots(settlement_id uuid,operator_id uuid);
  create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,is_ready boolean,is_current boolean,sha256 text);
  create table public.rr_lease_mail_events(document_id uuid,rejected_at timestamptz);
  create table public.rr_lease_ledger_entries(id uuid default gen_random_uuid(),operator_id uuid,settlement_id uuid,load_id uuid,source_id uuid,
    source_kind text,entry_type text,amount_cents bigint,fee_bps int,paid_by text,driver_effect_cents bigint,carrier_effect_cents bigint,
    status text,description text,source_reference text,source_wallet_document_id uuid,reversal_of_id uuid);
  create table public.rr_lease_cost_reviews(settlement_id uuid,kind text,outcome text);
  create table public.rr_lease_wallet_documents(id uuid primary key,operator_id uuid,category text,issued_on date,title text,file_name text,
    sha256 text,is_ready boolean,is_current boolean);
  create table rr_lease_private.weekly_cost_schedules(operator_id uuid,kind text,paid_by text,
    weekly_cents bigint,first_week date,last_week date);
  create table rr_lease_private.driver_stop_pods(load_id uuid,document_id uuid,stop_key text,attached_at timestamptz);
  create table rr_lease_private.driver_stop_completions(load_id uuid,stop_key text,done_at timestamptz);
  create table rr_lease_private.fixture_billed(id uuid);
  create function public.rr_company_billing_status(ids uuid[]) returns jsonb language sql stable as $$
    select coalesce(jsonb_agg(jsonb_build_object('status','invoiced')),'[]') from rr_lease_private.fixture_billed where id=any(ids)
  $$;
  ${await extract('20261126195000_rr_phase1_step2c_report_archive','rr_lease_private.step2c_lock_carrier')}
  ${await extract('20261128192000_driver_route_stops','rr_lease_private.route_stops')}
  insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind)
    values(gen_random_uuid(),'${owner}','carrier'),('${operator}','${owner}','leased'),('${relay}','${owner}','leased');
  insert into public.rr_lease_settlements values('${settlement}','${operator}','draft','${week}');
  insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,gross_cents,status,pickup_address,delivery_address,steps)
    values('${trip}','${operator}','ABC123','Broker',390000,'assigned','A','C','[{"kind":"delivery","address":"B"},{"kind":"delivery","address":"C"}]'),
      ('${second}','${operator}','ABC124','Broker',670000,'picked_up','D','E','[]'),
      ('${active}','${operator}','ABC125','Broker',500000,'assigned','E','F','[]');
  insert into rr_lease_private.fixture_billed values ('${trip}'),('${second}');
  insert into public.rr_lease_documents values ('${doc}','${trip}','pod',true,true,repeat('a',64)),('${dup}','${trip}','pod',true,true,repeat('b',64)),
    ('${proof}','${trip}','pod',true,true,repeat('c',64));
  insert into rr_lease_private.driver_stop_pods select l.id,x.id,s->>'key',x.stamp
    from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s cross join (values
    ('${doc}'::uuid,'2','2026-12-07T05:59:59Z'::timestamptz),('${dup}','2','2026-12-07T06:01:00Z'),('${proof}','1','2026-12-02T10:00Z')) x(id,n,stamp)
    where l.id='${trip}' and s->>'kind'='delivery' and s->>'number'=x.n;
  insert into rr_lease_private.driver_stop_completions select l.id,s->>'key','2026-12-07T06:00Z'
    from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
    where l.id='${second}' and s->>'kind'='delivery' or l.id='${trip}' and s->>'kind'='pickup';
  insert into public.rr_lease_wallet_documents values('${receipt}','${operator}','fuel_receipt','2026-12-04','Fuel','Fuel.pdf',repeat('d',64),true,true);
  insert into public.rr_lease_ledger_entries(operator_id,settlement_id,entry_type,paid_by,status,source_wallet_document_id,amount_cents,
    driver_effect_cents,source_reference) values('${operator}','${settlement}','FUEL','carrier','DRAFT','${receipt}',-19347,-19347,'actual-fuel');
  `);
  await run(await read('20261206235000_company_freight_week'));
  assert.equal(await value("select has_function_privilege('anon','public.rr_company_freight_week(uuid,date)','execute')"),false);
  assert.equal(await value("select has_table_privilege('authenticated','rr_lease_private.freight_week_drafts','select')"),false);
  for(const uid of [driver,other]){
    await as(uid);
    await assert.rejects(fetchWeek(),/carrier owner/);
    await assert.rejects(save({week_start:week,operator_id:operator}),/Carrier required/);
  }
  await as(owner);
  await assert.rejects(fetchWeek('2026-12-01'),/Monday/);
  const excluded=await fetchWeek(week,relay);
  assert.equal(excluded.eligible,false);
  await assert.rejects(save(excluded,[],33300),/locked/);
  const initial=await fetchWeek();
  assert.equal(initial.loads.length,1);
  assert.deepEqual(initial.loads.map(i=>[i.id,i.delivery_date,i.all_stops_done,i.date_source,i.total,i.with_proof]),[[trip,'2026-12-06',true,'pod',2,2]]);
  assert.deepEqual((await fetchWeek(next)).loads.map(i=>[i.id,i.delivery_date,i.date_source]),[[second,next,'stop']]);
  assert.deepEqual(initial.ledger.map(e=>[e.status,e.purchased_on,e.driver_effect_cents]),[['DRAFT','2026-12-04',-19347]]);
  assert.equal(initial.receipts.length,1);
  const one={kind:'drug_test',reference:'Invoice A-123',description:'Screening',amount_cents:3456};
  await assert.rejects(save(initial,[{...one,amount_cents:-5}]),/amount/);
  await assert.rejects(save(initial,[one,{...one,reference:'  INVOICE  A-123 '}]),/already counted/);
  await assert.rejects(save(initial,[{...one,reference:'actual-fuel'}]),/already counted/);
  const first=await save(initial,[one],33300);
  assert.equal(first.saved_hash,first.source_hash);
  assert.equal(first.revision,1);
  assert.deepEqual(first.extras,[one]);
  assert.deepEqual(await fetchWeek(),first);
  assert.equal((await save(first,[one],33300)).revision,1);
  await assert.rejects(save(initial,[one],33300),/changed/);
  await run('reset role');
  await run(await read('20261207030000_freight_fuel_deferrals'));
  assert.equal(await value("select has_table_privilege('authenticated','rr_lease_private.freight_fuel_deferrals','insert')"),false);
  await as(owner);
  assert.deepEqual(await fetchWeek(),first,'unchanged purchase weeks preserve saved hashes');
  await run('reset role;begin');
  const sunday=randomUUID(),future=randomUUID();
  await admin(`insert into public.rr_lease_settlements values('${future}','${operator}','draft','${next}');
    insert into public.rr_lease_wallet_documents values('${sunday}','${operator}','fuel_receipt','2026-12-06','Sunday','Fuel.pdf',repeat('f',64),true,true);
    insert into public.rr_lease_ledger_entries(operator_id,settlement_id,entry_type,paid_by,status,source_wallet_document_id,amount_cents,
      driver_effect_cents,source_reference) values('${operator}','${future}','FUEL','carrier','DRAFT','${sunday}',-20000,-20000,'sunday');
  `);
  assert.equal((await fetchWeek()).receipts.length,2,'ordinary Sunday purchases remain in the purchase week');
  await admin(`insert into rr_lease_private.freight_fuel_deferrals(receipt_id,operator_id,purchased_on,week_start,reason)
    values('${sunday}','${operator}','2026-12-06','${next}','Owner request')`);
  assert.deepEqual(await fetchWeek(),first,'the previous draft and hash stay intact');
  const carry=await fetchWeek(next);
  assert.deepEqual(carry.receipts.map(r=>[r.id,r.issued_on,r.deferred_to]),[[sunday,'2026-12-06',next]]);
  assert.equal(carry.ledger[0].purchased_on,'2026-12-06');
  const {freightWeek}=await import('../../app/operator/freightWeek.js');
  assert.equal(freightWeek(carry).fuelCents,20000);
  assert.deepEqual(freightWeek(carry).blockers,[]);
  assert.equal((await fetchWeek('2026-12-14')).receipts.length,0);
  await run('rollback');
  await as(owner);
  const upcoming=await fetchWeek(next);
  assert.equal(upcoming.schedules[0].weekly_cents,33300);
  assert.deepEqual(upcoming.extras,[]);
  await assert.rejects(save(upcoming,[one]),/already counted/);
  const revised=await save(upcoming,[],35000,750);
  assert.deepEqual(revised.schedules.map(s=>[s.kind,s.weekly_cents]),[['eld',750],['insurance',35000]]);
  assert.deepEqual(await fetchWeek(),first,'a future rate cannot change a historical draft');
  const paused=await save(await fetchWeek('2026-12-14'),[],0,null);
  assert.deepEqual(paused.schedules.map(s=>[s.kind,s.weekly_cents]),[['eld',750],['insurance',0]]);
  await admin(`insert into rr_lease_private.weekly_cost_schedules values('${operator}','insurance','carrier',30000,'2026-12-21',null)`);
  const existingContract=await fetchWeek('2026-12-21');
  assert.equal(existingContract.schedules.find(s=>s.kind==='insurance').source,'contract');
  await assert.rejects(save(existingContract,[],33300),/authorized rate/);
  await admin(`update public.rr_lease_loads set gross_cents=399000 where id='${trip}'`);
  await assert.rejects(save(first,[one]),/changed/);
  await admin(`update public.rr_lease_loads set actual_delivery_date='${next}' where id='${trip}'`);
  const moved=await fetchWeek(next);
  assert.equal(moved.loads.find(l=>l.id===trip).prior_week,week);
  await assert.rejects(save(moved),/another week/);
  await admin(`update public.rr_lease_settlements set status='issued' where id='${settlement}'`);
  await assert.rejects(save(await fetchWeek()),/locked/);
  await admin(`update public.rr_lease_settlements set status='paid' where id='${settlement}'`);
  await assert.rejects(save(await fetchWeek()),/locked/);
  await admin(`update public.rr_lease_operators set company_archived_at=now() where id='${operator}'`);
  await assert.rejects(fetchWeek(),/carrier owner/);
  await run('reset role');
  assert.equal(await value('select count(*)::int from public.rr_lease_ledger_entries'),1);
  assert.equal(await value('select count(*)::int from rr_lease_private.freight_week_drafts'),3);
  console.log('Passed owner, driver, Relay exclusion, Chicago midnight, stop evidence, idempotence, recurring terms, one-time references, stale and locked statement tests.');
}finally{await pg.close();}
