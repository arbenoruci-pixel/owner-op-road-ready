// Run with a disposable PGlite instance. No live database, emails or payments.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
async function extract(name,fn){
  const sql=await read(name),start=sql.indexOf('function '+fn+'(');
  assert.ok(start>=0,fn);
  return sql.slice(sql.lastIndexOf('create ',start),sql.indexOf('$$;',start)+3);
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

  // A closed office draft with a billed, unallocated POD and six unposted fuel
  // purchases. The adjacent issued week is governed by the real statement guard.
  const [leased,draftId,issuedId,billed,pod]=Array.from({length:5},()=>randomUUID());
  const closed='2024-12-02',issued='2024-12-09';
  const today=await value("select (now() at time zone 'America/Chicago')::date::text");
  const current=await value("select date_trunc('week',now() at time zone 'America/Chicago')::date::text");
  await run(`
    alter table public.rr_lease_operators add column driver_user_id uuid;
    alter table public.rr_lease_settlements add primary key(id), add unique(operator_id,week_start),
      add column payment_amount_cents bigint,add column payment_reference text,add column paid_at timestamptz,
      add column expected_pay_date date,add column currency text default 'USD';
    alter table public.rr_lease_settlement_snapshots add column net_cents bigint,add column issued_at timestamptz default now(),
      add column snapshot jsonb;
    alter table public.rr_lease_ledger_entries add column created_at timestamptz default now();
    alter table public.rr_lease_loads add column tonu_confirmation_id uuid;
    alter table public.rr_lease_mail_events add column load_id uuid,add column verified_for_billing boolean;
    create table public.rr_lease_amazon_import_rows(load_id uuid,operator_id uuid,source_kind text,verified_at timestamptz,
      amount_cents bigint,report_status text);
    ${await extract('20261126154155_rr_phase1_financial_source_integrity_and_receipt_proof','rr_lease_private.phase1_load_eligible')}
    grant usage on schema auth to authenticated;
    grant select on public.rr_lease_operators to authenticated;
    alter table public.rr_lease_operators enable row level security;
    create policy fixture_reader on public.rr_lease_operators for select to authenticated
      using (auth.uid() in (carrier_user_id,driver_user_id));
    insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,workspace_kind)
      values('${leased}','${owner}','${driver}','leased');
    insert into rr_lease_private.freight_week_rates(operator_id,kind,first_week,weekly_cents)
      values('${leased}','insurance','${closed}',33300);
    insert into public.rr_lease_settlements(id,operator_id,status,week_start)
      values('${draftId}','${leased}','draft','${closed}'),('${issuedId}','${leased}','issued','${issued}');
    insert into public.rr_lease_settlement_snapshots(settlement_id,operator_id,net_cents)
      values('${issuedId}','${leased}',597463);
    ${await extract('20261126153937_rr_phase1_ledger_backfill_and_authoritative_settlement','rr_lease_private.statement_guard')}
    create trigger rr_lease_statement_change before update on public.rr_lease_settlements
      for each row execute function rr_lease_private.statement_guard();
    insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,gross_cents,status,ledger_mode,
      pickup_address,delivery_address,steps,actual_delivery_date) values
      ('${billed}','${leased}','A1','Broker',390000,'assigned','ITEMIZED','A','B','[]',null),
      (gen_random_uuid(),'${leased}','A2','Broker',670000,'delivered','LEGACY_TOTAL','B','C','[]','2024-12-08'),
      (gen_random_uuid(),'${leased}','A3','Broker',200000,'delivered','LEGACY_TOTAL','B','D','[]','${today}');
    insert into rr_lease_private.fixture_billed values('${billed}');
    insert into public.rr_lease_documents values('${pod}','${billed}','pod',true,true,repeat('a',64));
    insert into rr_lease_private.driver_stop_pods select l.id,'${pod}',s->>'key','2024-12-05T12:00Z'
      from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
      where l.id='${billed}' and s->>'kind'='delivery';
    insert into public.rr_lease_wallet_documents
      select gen_random_uuid(),'${leased}','fuel_receipt','${closed}','Fuel '||i,'Fuel.pdf',repeat(i::text,64),true,true
      from generate_series(1,6) i;
    insert into public.rr_lease_ledger_entries(operator_id,settlement_id,entry_type,paid_by,status,source_wallet_document_id,
      amount_cents,driver_effect_cents,source_reference)
      select operator_id,'${draftId}','FUEL','carrier','DRAFT',id,cost,cost,title
      from public.rr_lease_wallet_documents cross join lateral
        (select case when title='Fuel 6' then -48386 else -40000 end cost) c where operator_id='${leased}';
  `);
  await run(await read('20261214042945_company_freight_payments'));
  await run(await read('20261214045111_company_freight_document_reviews'));
  const reviewSignature='public.rr_company_freight_document_reviews(uuid,date,text,uuid,boolean)';
  for(const role of ['anon','service_role']){
    assert.equal(await value(`select has_function_privilege('${role}','${reviewSignature}','execute')`),false);
  }
  assert.equal(await value("select has_table_privilege('authenticated','rr_lease_private.freight_document_reviews','select')"),false);
  const checklist=(date,...change)=>value(change.length
    ?'select public.rr_company_freight_document_reviews($1,$2,$3,$4,$5)'
    :'select public.rr_company_freight_document_reviews($1,$2)',[leased,date,...change]);
  const signature='public.rr_company_record_freight_payment(uuid,date,integer,text,bigint,boolean)';
  assert.equal(await value(`select has_function_privilege('anon','${signature}','execute')`),false);
  await as(owner);
  const extras=[{kind:'eld',reference:'ELD 001',description:'Equipment',amount_cents:13086},
    {kind:'drug_test',reference:'Lab 002',description:'Testing',amount_cents:10100}];
  const past=await save(await fetchWeek(closed,leased),extras);
  const estimate=freightWeek(past);
  assert.deepEqual(estimate.blockers,[]);
  assert.equal(estimate.fuelCount,6);
  assert.equal(estimate.netCents,670328);
  const mark=(raw,{cents=estimate.netCents,confirmed=true,week=raw.week_start}={})=>
    value('select public.rr_company_record_freight_payment($1,$2,$3,$4,$5,$6)',
      [raw.operator_id,week,raw.revision,raw.source_hash,cents,confirmed]);
  const history=()=>value(`select count(operator_id)::int from public.rr_lease_freight_payments where operator_id='${leased}'`);
  for(const uid of [driver,other]){
    await as(uid);
    await assert.rejects(mark(past),{code:'42501'});
    await assert.rejects(checklist(closed),{code:'42501'});
    await assert.rejects(checklist(closed,'pod',pod,true),{code:'42501'});
  }
  await as(owner);
  const fuel=past.receipts[0].id;
  const fuelCheck={kind:'fuel',document_id:fuel},podCheck={kind:'pod',document_id:pod};
  assert.deepEqual(await checklist(closed),[]);
  for(const change of [['fuel',pod,true],['invoice',pod,true],['pod',null,true],['pod',pod,null],
    ['fuel',receipt,true],['pod',doc,true],['pod',randomUUID(),false]]){
    await assert.rejects(checklist(closed,...change),{code:'22023'});
  }
  await assert.rejects(checklist(issued,'fuel',fuel,true),{code:'22023'});
  await assert.rejects(checklist(issued,'pod',pod,true),{code:'22023'});
  for(let i=0;i<2;i++)assert.deepEqual(await checklist(closed,'fuel',fuel,true),[fuelCheck]);
  assert.deepEqual(await checklist(closed,'pod',pod,true),[fuelCheck,podCheck]);
  for(let i=0;i<2;i++)assert.deepEqual(await checklist(closed,'pod',pod,false),[fuelCheck]);
  assert.deepEqual(await fetchWeek(closed,leased),past,'checks leave the draft and source hash unchanged');
  const open=await fetchWeek(current,leased);
  assert.ok(freightWeek(open).netCents>0);
  await assert.rejects(mark(open,{cents:freightWeek(open).netCents}));
  await assert.rejects(mark({...past,revision:0}),{code:'40001'});
  await assert.rejects(mark({...past,source_hash:'f'.repeat(64)}),{code:'40001'});
  for(const patch of [{cents:670329},{cents:0},{week:'2099-12-28'},{confirmed:false},{confirmed:null}])await assert.rejects(mark(past,patch));
  assert.equal(await history(),0);
  const recorded=await mark(past);
  assert.equal(recorded.status,'paid');
  assert.equal(recorded.payment_amount_cents,670328);
  assert.deepEqual(await mark(past),recorded,'lost responses can be replayed without duplicating a payment');
  const paidWeek=await fetchWeek(closed,leased);
  assert.equal(paidWeek.status,'paid');
  assert.equal(paidWeek.recorded_payment.payment_amount_cents,670328);
  assert.deepEqual(await checklist(closed),[fuelCheck],'payment cannot check additional documents');
  assert.deepEqual(await checklist(closed,'pod',pod,true),[fuelCheck,podCheck]);
  assert.deepEqual(await fetchWeek(closed,leased),paidWeek,'checklist does not edit paid evidence');
  assert.equal(await value("select ($1::timestamptz at time zone 'America/Chicago')::date::text",[recorded.paid_at]),today);
  await assert.rejects(save(past,extras),/locked/);
  await assert.rejects(mark(past,{cents:1}));
  assert.equal(await history(),1);
  await as(driver);
  assert.equal(await history(),1);
  await assert.rejects(run('select * from public.rr_lease_freight_payments'),{code:'42501'});
  await assert.rejects(run('delete from public.rr_lease_freight_payments'),{code:'42501'});
  await as(other);
  assert.equal(await history(),0);
  await run('reset role');
  assert.equal(await value(`select status from public.rr_lease_settlements where id='${draftId}'`),'draft');
  assert.equal(await value(`select count(*)::int from public.rr_lease_ledger_entries where settlement_id='${draftId}' and status='DRAFT'`),6);
  assert.equal(await value(`select settlement_id from public.rr_lease_loads where id='${billed}'`),null);
  await as(owner);
  const locked=await fetchWeek(issued,leased);
  const paidCheck={cents:597463};
  await assert.rejects(mark({...locked,week_start:closed},paidCheck),{code:'23505'});
  await assert.rejects(mark(locked,{...paidCheck,cents:597464}));
  const paidIssued=await mark(locked,paidCheck);
  assert.equal(paidIssued.payment_amount_cents,597463);
  assert.deepEqual(await mark(locked,paidCheck),paidIssued);
  await assert.rejects(mark(locked,{cents:1}),{code:'23505'});
  await run('reset role');
  assert.equal(await value(`select status from public.rr_lease_settlements where id='${issuedId}'`),'paid');
  assert.equal(await value(`select payment_reference from public.rr_lease_settlements where id='${issuedId}'`),'Owner confirmed in MyLoad · week of '+issued+' · no bank reference');

  // Recording an external payment never skips accounting checks. When the
  // ledger is independently reconciled later, only an exact match may issue.
  const issue=()=>run(`update public.rr_lease_settlements set status='issued' where id='${draftId}'`);
  await assert.rejects(issue(),/Review insurance/);
  await run(`insert into public.rr_lease_cost_reviews select '${draftId}',kind,'complete'
    from unnest(array['insurance','fuel','eld']) as kind`);
  await assert.rejects(issue(),/Unverified ledger/);
  await run(`
    update public.rr_lease_ledger_entries set status='POSTED' where settlement_id='${draftId}';
    update public.rr_lease_loads set status='delivered',settlement_id='${draftId}',
      actual_delivery_date=coalesce(actual_delivery_date,'2024-12-05')
      where operator_id='${leased}' and load_number in ('A1','A2');
    insert into public.rr_lease_documents select gen_random_uuid(),id,'pod',true,true,repeat('b',64)
      from public.rr_lease_loads where settlement_id='${draftId}' and load_number='A2';
    insert into public.rr_lease_documents select gen_random_uuid(),id,'ratecon',true,true,md5(id::text)||md5(id::text)
      from public.rr_lease_loads where settlement_id='${draftId}';
    update public.rr_lease_loads l set final_pod_id=d.id from public.rr_lease_documents d
      where d.load_id=l.id and d.kind='pod' and l.settlement_id='${draftId}';
    insert into public.rr_lease_ledger_entries(operator_id,settlement_id,load_id,status,entry_type,amount_cents,driver_effect_cents)
      select operator_id,settlement_id,id,'POSTED','FREIGHT',gross_cents,gross_cents*share_bps/10000
      from public.rr_lease_loads where settlement_id='${draftId}';
    insert into public.rr_lease_ledger_entries(operator_id,settlement_id,status,entry_type,amount_cents,driver_effect_cents)
      select '${leased}','${draftId}','POSTED',kind,cents,cents from (values
        ('INSURANCE',-33300),('ELD',-13086),('OTHER',-10101)) t(kind,cents);
  `);
  await assert.rejects(issue(),/official evidence/);
  await run(`insert into public.rr_lease_mail_events(document_id,load_id,verified_for_billing)
    select d.id,l.id,true from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
    where l.settlement_id='${draftId}'`);
  await assert.rejects(issue(),/Reconcile the issued total/);
  assert.equal(await value(`select count(*)::int from public.rr_lease_settlement_snapshots where settlement_id='${draftId}'`),0);
  await run(`update public.rr_lease_ledger_entries set amount_cents=-10100,driver_effect_cents=-10100
    where settlement_id='${draftId}' and entry_type='OTHER'`);
  await issue();
  assert.equal(await value(`select status from public.rr_lease_settlements where id='${draftId}'`),'paid');
  assert.equal(await value(`select payment_reference from public.rr_lease_settlements where id='${draftId}'`),'Owner confirmed in MyLoad · week of '+closed+' · no bank reference');
  assert.equal(await value(`select net_cents from public.rr_lease_settlement_snapshots where settlement_id='${draftId}'`),670328);
  assert.equal(await history(),2);
  console.log('Passed owner payment confirmation, draft receipt, history isolation and issued snapshot checks.');

  // A later replacement must not inherit a mark, even when the payment
  // snapshot predates the replacement. No receipt imported later may enter it.
  const rate=await value(`select id from public.rr_lease_documents where load_id='${billed}' and kind='ratecon'`);
  const replacement=randomUUID(),late=randomUUID(),carried=randomUUID();
  await as(owner);
  assert.deepEqual(await checklist(closed,'ratecon',rate,true),[fuelCheck,podCheck,{kind:'ratecon',document_id:rate}]);
  await admin(`
    update public.rr_lease_documents set is_current=false where id='${rate}';
    insert into public.rr_lease_documents values ('${replacement}','${billed}','ratecon',true,true,repeat('f',64));
    update public.rr_lease_wallet_documents set is_current=false where id='${fuel}';
    insert into public.rr_lease_wallet_documents values
      ('${late}','${leased}','fuel_receipt','${closed}','Late fuel','Late.pdf',repeat('c',64),true,true);
  `);
  assert.deepEqual(await checklist(closed),[podCheck]);
  for(const [kind,id] of [['ratecon',rate],['fuel',fuel],['fuel',late]]){
    await assert.rejects(checklist(closed,kind,id,true),{code:'22023'});
  }
  assert.deepEqual(await checklist(closed,'ratecon',replacement,true),[podCheck,{kind:'ratecon',document_id:replacement}]);
  assert.deepEqual(await fetchWeek(closed,leased),paidWeek);
  // An older paid statement has no office payment receipt and uses the
  // live week reader. The Sunday fuel was carried into Monday's week.
  const legacy='2024-11-25';
  await admin(`
    insert into public.rr_lease_settlements(id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents)
      values(gen_random_uuid(),'${leased}','${legacy}','paid',now(),'Legacy payment',10000);
    insert into public.rr_lease_wallet_documents values
      ('${carried}','${leased}','fuel_receipt','2024-11-24','Sunday fuel','Sun.pdf',repeat('d',64),true,true);
    insert into rr_lease_private.freight_fuel_deferrals(receipt_id,operator_id,purchased_on,week_start,reason)
      values('${carried}','${leased}','2024-11-24','${legacy}','Fixture carry');
  `);
  const original=await fetchWeek(legacy,leased);
  assert.equal(original.status,'paid');
  assert.deepEqual(await checklist(legacy),[]);
  await assert.rejects(checklist('2024-11-18','fuel',carried,true),{code:'22023'});
  assert.deepEqual(await checklist(legacy,'fuel',carried,true),[{kind:'fuel',document_id:carried}]);
  assert.deepEqual(await checklist(legacy,'fuel',carried,false),[]);
  assert.deepEqual(await fetchWeek(legacy,leased),original);
  assert.equal(await history(),2);
  console.log('Passed independent owner document review, deferral, replacement and paid week checks.');

  // Billed trips where only the actual delivery day needs confirmation.
  await run('reset role');
  const carrier=await value("select id from public.rr_lease_operators where workspace_kind='carrier'");
  const [haul,own,firstPod,lastPod,rescan,ownPod]=Array.from({length:6},()=>randomUUID());
  await run(`
    alter table public.rr_lease_loads add column updated_at timestamptz default clock_timestamp(),
      add column pod_received_at timestamptz;
    create table public.rr_lease_factoring(load_id uuid primary key);
    create table rr_lease_private.company_packet_attempts(load_id uuid,status text);
    ${await extract('20261126073000_leased_operator_workspace','rr_lease_private.load_guard')}
    create trigger rr_lease_load_change before insert or update on public.rr_lease_loads
      for each row execute function rr_lease_private.load_guard();
    ${await extract('20261126153937_rr_phase1_ledger_backfill_and_authoritative_settlement','rr_lease_private.phase1_sync_load')}
    ${await extract('20261126153937_rr_phase1_ledger_backfill_and_authoritative_settlement','rr_lease_private.phase1_load_sync_trigger')}
    create trigger rr_phase1_load_sync after update on public.rr_lease_loads
      for each row execute function rr_lease_private.phase1_load_sync_trigger();
    insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,gross_cents,status,
      pickup_address,delivery_address,steps,pod_received_at) values
      ('${haul}','${leased}','B1','Broker',250000,'picked_up','A','C',
        '[{"kind":"delivery","address":"B"},{"kind":"delivery","address":"C"}]','2023-03-07T02:00Z'),
      ('${own}','${carrier}','B2','Broker',100000,'assigned','A','B','[]','2023-03-06T16:00Z');
    insert into rr_lease_private.fixture_billed values('${haul}'),('${own}');
    insert into public.rr_lease_documents values
      ('${firstPod}','${haul}','pod',true,true,repeat('a',64)),
      ('${lastPod}','${haul}','pod',true,true,repeat('b',64)),
      ('${rescan}','${haul}','pod',true,true,repeat('c',64)),
      ('${ownPod}','${own}','pod',true,true,repeat('d',64));
    insert into rr_lease_private.driver_stop_pods
      select l.id,d.id,s->>'key',x.stamp::timestamptz from public.rr_lease_loads l
      join public.rr_lease_documents d on d.load_id=l.id
      join (values ('${firstPod}','1','2023-03-11T21:00Z'),('${lastPod}','2','2023-03-09T05:59Z'),
        ('${rescan}','2','2023-03-09T06:05Z'),('${ownPod}','1','2023-03-10T09:00Z')) x(id,n,stamp)
        on d.id=x.id::uuid cross join lateral rr_lease_private.route_stops(l) s
      where s->>'kind'='delivery' and s->>'number'=x.n;
    insert into rr_lease_private.driver_stop_completions select l.id,s->>'key','2023-03-08T05:55Z'
      from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
      where l.id in ('${haul}','${own}') and s->>'kind'='delivery' and s->>'number'='1';
  `);
  await run(await read('20261214051705_company_delivery_date_review'));
  const rpc='public.rr_company_delivery_date_review';
  for(const role of ['anon','service_role']){
    assert.equal(await value(`select has_function_privilege('${role}','${rpc}(uuid,uuid,date,timestamptz,uuid)','execute')`),false);
  }
  assert.equal(await value("select has_table_privilege('authenticated','rr_lease_private.delivery_date_reviews','select')"),false);
  const review=(oid=leased,lid=haul)=>value(`select ${rpc}($1,$2)`,[oid,lid]);
  const confirm=(r,day=r.suggested_date,file=r.final_pod_ids[0])=>
    value(`select ${rpc}($1,$2,$3,$4,$5)`,[r.operator_id,r.load_id,day,r.version,file]);
  const financialWeek='2023-03-06';
  await as(owner);
  const context=await review();
  assert.deepEqual(context,{operator_id:leased,load_id:haul,version:context.version,actual_delivery_date:null,
    source:'pod',suggested_date:'2023-03-08',stop_number:2,stop_count:2,final_pod_ids:[lastPod,rescan],
    locked_week:financialWeek,paid_week:null,recorded_date:null,blocked_reason:null});
  for(const uid of [driver,other]){
    await as(uid);
    await assert.rejects(review(),{code:'42501'});
    await assert.rejects(confirm(context),{code:'42501'});
  }
  await as(owner);
  await assert.rejects(review(carrier,haul),{code:'42501'});
  await assert.rejects(confirm({...context,version:null}),{code:'22023'});
  await assert.rejects(confirm({...context,version:'2020-01-01T00:00Z'}),{code:'40001'});
  await assert.rejects(confirm(context,'2023-03-08',firstPod),{code:'40001'});
  await assert.rejects(confirm(context,'2023-03-06'),/earlier completed delivery/);
  await assert.rejects(confirm(context,'2023-03-13'),/accounting review/);
  await assert.rejects(confirm(context,'2099-12-20'),/today/);
  await admin(`insert into public.rr_lease_mail_events(document_id,load_id,rejected_at) values('${firstPod}','${haul}',now())`);
  assert.match((await review()).blocked_reason,/delivery 1 of 2/);
  await assert.rejects(confirm(context),/delivery 1 of 2/);
  await admin(`delete from public.rr_lease_mail_events where document_id='${firstPod}';
    update public.rr_lease_documents set is_current=false where id='${lastPod}'`);
  assert.deepEqual((await review()).final_pod_ids,[rescan]);
  await assert.rejects(confirm(context),{code:'40001'});
  await admin(`update public.rr_lease_documents set is_current=true where id='${lastPod}';
    insert into public.rr_lease_ledger_entries(source_kind,source_id,status) values('LEGACY_LOAD','${haul}','POSTED')`);
  await assert.rejects(confirm(context),/ledger entry/);
  await admin(`delete from public.rr_lease_ledger_entries where source_id='${haul}';
    insert into public.rr_lease_factoring values('${haul}')`);
  await assert.rejects(confirm(context),/factoring/);
  await admin(`delete from public.rr_lease_factoring where load_id='${haul}';
    delete from rr_lease_private.fixture_billed where id='${haul}'`);
  await assert.rejects(confirm(context),/invoice status/);
  await admin(`insert into rr_lease_private.fixture_billed values('${haul}')`);
  const beforePayment=await save(await fetchWeek(financialWeek,leased),[]);
  await mark(beforePayment,{cents:230000});
  const originalPayment=await fetchWeek(financialWeek,leased);
  // Proof uploaded after payment must not add a missing trip to the paid week.
  const [unlistedTrip,latePod]=[randomUUID(),randomUUID()];
  await admin(`insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,gross_cents,status,
      pickup_address,delivery_address,steps,pod_received_at) values
      ('${unlistedTrip}','${leased}','B3','Broker',50000,'assigned','A','B','[]','2023-03-09T12:00Z');
    insert into rr_lease_private.fixture_billed values('${unlistedTrip}');
    insert into public.rr_lease_documents values('${latePod}','${unlistedTrip}','pod',true,true,repeat('e',64));
    insert into rr_lease_private.driver_stop_pods select l.id,'${latePod}',s->>'key','2023-03-09T12:00Z'
      from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
      where l.id='${unlistedTrip}' and s->>'kind'='delivery'`);
  const outside=await review(leased,unlistedTrip);
  assert.equal(outside.paid_week,null);
  assert.match(outside.blocked_reason,/week is already locked/);
  await assert.rejects(confirm(outside),/week is already locked/);
  // A later completion changes the suggested date, never the prior paid week.
  await admin(`insert into rr_lease_private.driver_stop_completions select load_id,stop_key,'2023-03-13T11:00Z'
    from rr_lease_private.driver_stop_pods where document_id='${lastPod}'`);
  const dateReview=await review();
  assert.equal(dateReview.source,'stop');
  assert.equal(dateReview.suggested_date,'2023-03-13');
  assert.equal(dateReview.paid_week,financialWeek);
  assert.equal(dateReview.recorded_date,'2023-03-08');
  await assert.rejects(confirm(dateReview),/accounting review/);
  const result=await confirm(dateReview,'2023-03-09');
  assert.equal(result.actual_delivery_date,'2023-03-09');
  assert.notEqual(result.version,context.version);
  assert.deepEqual(await confirm(dateReview,'2023-03-09'),result);
  await assert.rejects(confirm(dateReview,'2023-03-10'),{code:'40001'});
  assert.deepEqual(await fetchWeek(financialWeek,leased),originalPayment);
  const ownReview=await review(carrier,own);
  assert.equal(ownReview.locked_week,null);
  assert.equal(ownReview.suggested_date,'2023-03-07');
  assert.equal((await confirm(ownReview)).actual_delivery_date,'2023-03-07');
  await run('reset role');
  assert.equal(await value(`select count(*)::int from rr_lease_private.delivery_date_reviews where actor='${owner}'`),2);
  assert.equal(await value(`select proof_id from rr_lease_private.delivery_date_reviews where load_id='${haul}'`),lastPod);
  assert.equal(await value(`select count(*)::int from public.rr_lease_loads where id in ('${haul}','${own}')
    and settlement_id is null and final_pod_id is null and status in ('picked_up','assigned')`),2);
  assert.equal(await value(`select count(*)::int from public.rr_lease_ledger_entries where load_id in ('${haul}','${own}')`),0);
  console.log('Passed delivery date proof, owner, Chicago, stale, accounting lock and replay checks.');
}finally{await pg.close();}
