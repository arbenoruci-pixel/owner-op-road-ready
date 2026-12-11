// Isolated PostgreSQL execution only. The real route, arrival, terminal and
// completion guards run against synthetic users; no provider or live load runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
async function section(name,start,end){
  const sql=await migration(name),a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0 && b>a,`fixture section ${name}: ${start}`);
  return sql.slice(a,b);
}

test('durable driver actions preserve tap times, current scope, guarded effects and replay receipts',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,other,op,otherOp,load,bol]=Array.from({length:7},()=>randomUUID());
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const setup=sql=>db.exec('reset role;'+sql);
  const as=user=>db.exec(`reset role;set role authenticated;set request.actor='${user}';`);
  const terminal='20261205010000_driver_terminal_steps';
  const arrivals='20261205001000_auto_broker_stop_arrivals';
  const denied={code:'42501'},invalid={code:'22023'},duplicate={code:'23505'};
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;create schema test;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz default now(),
      deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.actor',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,workspace_kind text,carrier_user_id uuid,driver_user_id uuid,
      driver_name text,company_archived_at timestamptz,arrival_driver_changed_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text default 'FREIGHT',status text default 'assigned',
      steps jsonb default '[]',pickup_address text,delivery_address text,pickup_number text,delivery_number text,
      pickup_at timestamptz,delivery_at timestamptz,pickup_timezone text,delivery_timezone text,broker_rules jsonb default '{}',
      final_pod_id uuid,load_number text,billing_channel text,reefer_instructions text,gross_cents bigint,
      updated_at timestamptz default now()-interval '1 day',arrival_route_changed_at timestamptz default now()-interval '1 day');
    create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,is_ready boolean,operator_visible boolean,
      file_name text,created_at timestamptz default now());
    create table public.rr_lease_mail_events(document_id uuid,rejected_at timestamptz);
    create table rr_lease_private.pod_addenda(load_id uuid,document_id uuid,file_name text);
    create table rr_lease_private.pickup_bol_filings(document_id uuid,stop_key text);
    create table rr_lease_private.ratecon_test_loads(load_id uuid);
    create table rr_lease_private.pod_office_mail_transport(carrier_user_id uuid);
    create function rr_lease_private.company_access(uuid,uuid) returns boolean language sql stable as $$select false$$;
    create table test.notices(load_id uuid,stop_key text);
    create table test.receipts(load_id uuid,stop_key text,document_id uuid,status text);
    create function public.rr_driver_stop_mail_receipts(uuid) returns jsonb language sql stable security definer set search_path='' as $$
      select coalesce(jsonb_agg(jsonb_build_object('stopKey',stop_key,'documentId',document_id,'status',status)),'[]')
      from test.receipts where load_id=$1 $$;
    ${await section('20261128192000_driver_route_stops','create table rr_lease_private.driver_stop_completions','create function public.rr_lease_driver_route')}
    ${await section('20261202120000_driver_stop_arrivals','create table rr_lease_private.driver_stop_arrivals','-- Stable explicit stop IDs')}
    alter table rr_lease_private.driver_stop_arrivals add column reported_at timestamptz,
      add column broker_recipient text,add column broker_status text,add column broker_available_at timestamptz,
      add column facility_recipient text,add column facility_status text,add column facility_available_at timestamptz;
    ${await section(arrivals,'create function rr_lease_private.stop_broker_notice','create or replace function rr_lease_private.wake_pod_office_mail')}
    ${await section('20261202192732_broker_pickup_bol_mail','create function rr_lease_private.pickup_bol_recipient','create function rr_lease_private.pickup_bol_mail_state')}
    ${await section(terminal,'create table rr_lease_private.terminal_stop_progress','-- Keep a driver')}
    ${await section(terminal,'create function public.rr_driver_terminal_step','create or replace function public.rr_lease_driver_stop_done')}
    ${await section('20261202120400_driver_detention_timers','create table rr_lease_private.detention_stop_updates','-- Read a reviewed contact deadline')}
    create function rr_lease_private.detention_stops(uuid,uuid) returns table(arrival_id uuid,stop_key text)
      language sql stable set search_path='' as $$select id,stop_key from rr_lease_private.driver_stop_arrivals where load_id=$1 and actor=$2$$;
    ${await section('20261207071519_requested_stop_arrival_mail','create or replace function rr_lease_private.record_stop_arrival_with_notices','-- Same retry policy')}
    ${await section(arrivals,'create or replace function rr_lease_private.record_stop_arrival','create function rr_lease_private.bound_office_arrival_retries')}
    ${await section('20261202120200_driver_reported_arrival_time','create function public.rr_lease_driver_stop_arrive_at','create or replace function public.rr_office_notice_claim')}
    ${await section('20261202120200_driver_reported_arrival_time','create function rr_lease_private.stamp_arrival_driver','create or replace function rr_lease_private.add_arrival_state')}
    create function test.notice() returns trigger language plpgsql as $$
      begin insert into test.notices values(new.load_id,new.stop_key);return new;end $$;
    create trigger fixture_notice after insert on rr_lease_private.driver_stop_arrivals for each row execute function test.notice();
    insert into auth.users(id) values('${owner}'),('${driver}'),('${other}');
    insert into public.rr_lease_operators(id,workspace_kind,carrier_user_id,driver_user_id,driver_name) values
      ('${op}','leased','${owner}','${driver}','Fixture Driver'),('${otherOp}','leased','${other}','${other}','Other Driver');
    insert into rr_lease_private.pod_office_mail_transport values('${owner}');
    insert into public.rr_lease_loads(id,operator_id,load_number,steps,broker_rules) values('${load}','${op}','OFFLINE-FIXTURE',
      '[{"kind":"pickup","id":"P1","address":"Original pickup","detail":"Send BOL. Wait for broker clearance before leaving."},{"kind":"delivery","id":"D1","address":"Delivery"}]',
      '{"brokerEmail":"broker@example.test"}');
  `);
  await db.exec(await migration('20261206235900_pickup_loading'));
  await db.exec(`create table rr_lease_private.pickup_mail_packets(load_id uuid,stop_key text,status text,sent_parts int,changed_at timestamptz);
    ${await section('20261206235945_pickup_mail_parts','create or replace function rr_lease_private.guard_legacy_pickup_mail','-- Only the selected originals')}`);
  // Install the real legacy trigger too: a load status update changes the old
  // arrival epoch, even when its itinerary and driver assignment did not change.
  await db.exec(await section('20261202120200_driver_reported_arrival_time',
    'create function rr_lease_private.stamp_arrival_route','-- The assigned operator'));
  const oldTerminal=await query("select pg_get_functiondef('public.rr_driver_terminal_step(uuid,text,text)'::regprocedure)");
  const oldArrival=await query("select pg_get_functiondef('rr_lease_private.record_stop_arrival_with_notices(uuid,text,timestamptz,boolean)'::regprocedure)");
  await db.exec(await migration('20261211184907_driver_workflow_outbox'));
  assert.equal(await query("select pg_get_functiondef('public.rr_driver_terminal_step(uuid,text,text)'::regprocedure)"),oldTerminal,
    'installed-client terminal function remains intact');
  assert.equal(await query("select pg_get_functiondef('rr_lease_private.record_stop_arrival_with_notices(uuid,text,timestamptz,boolean)'::regprocedure)"),oldArrival,
    'installed-client arrival function remains intact');
  await as(driver);
  const [pickup,delivery]=await query('select public.rr_lease_driver_route($1)',[load]);
  assert.equal(pickup.workflowRouteVersion,'initial');
  assert.equal(pickup.workflowDriverVersion,'initial');
  const base=Date.now()-60*60*1000;
  const at=minutes=>new Date(base+minutes*60000).toISOString();
  const command=(action,minutes,extra={})=>({id:randomUUID(),operatorId:op,loadId:load,stopKey:pickup.key,
    action,at:at(minutes),payload:{routeVersion:pickup.workflowRouteVersion,driverVersion:pickup.workflowDriverVersion,...extra}});
  const apply=c=>query('select public.rr_driver_workflow_apply($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [c.id,c.operatorId,c.loadId,c.stopKey,c.action,c.at,JSON.stringify(c.payload)]);
  const count=async(table,where='true')=>{await setup('');return query(`select count(*)::int from ${table} where ${where}`);};
  const eqTime=(actual,expected)=>assert.equal(+new Date(actual),+new Date(expected));
  const arrival=command('arrive',0,{notifyBroker:true});

  await t.test('only the current authenticated account can use the scoped API',async()=>{
    await as(other);
    await assert.rejects(apply(arrival),denied);
    await as(driver);
    await assert.rejects(apply({...arrival,operatorId:otherOp}),denied);
    await assert.rejects(db.query('select * from rr_lease_private.driver_workflow_receipts'),denied);
    await assert.rejects(query('select rr_lease_private.driver_terminal_step_at($1,$2,$3,$4)',[load,pickup.key,'check_in',at(1)]),denied);
    await assert.rejects(query('select rr_lease_private.driver_workflow_arrival_at($1,$2,$3,$4)',[load,pickup.key,at(1),true]),denied);
    for(const role of ['anon','service_role']){
      await db.exec(`reset role;set role ${role}`);
      await assert.rejects(apply(arrival),denied);
    }
    await as('');
    await assert.rejects(apply(arrival),denied);
  });

  await t.test('lost arrival responses reuse the same receipt and one notice',async()=>{
    await as(driver);
    await assert.rejects(apply(command('check_in',1)),invalid);
    const first=await apply(arrival),again=await apply(arrival);
    eqTime(first.stop.arrivedAt,arrival.at);
    assert.ok(+new Date(first.stop.receivedAt)>+new Date(first.stop.arrivedAt)+50*60000);
    assert.equal(first.stop.brokerArrivalNotice,'queued');
    assert.equal(first.status,'applied');
    assert.equal(again.replayed,true);
    assert.equal(again.appliedAt,first.appliedAt);
    assert.deepEqual(again.stop,first.stop);
    await assert.rejects(apply({...arrival,at:at(0.1)}),duplicate);
    await assert.rejects(apply({...arrival,payload:{...arrival.payload,notifyBroker:false}}),duplicate);
    await apply({...arrival,id:randomUUID()});
    assert.equal(await count('test.notices'),1);
    assert.equal(await count('rr_lease_private.driver_stop_arrivals'),1);
    assert.equal(await count('rr_lease_private.driver_workflow_receipts'),2);
  });

  await t.test('physical stages and detention use the original tap time',async()=>{
    await as(driver);
    await assert.rejects(apply(command('handled',3)),invalid);
    const check=command('check_in',2),handled=command('handled',10);
    const checkReceipt=await apply(check);
    eqTime(checkReceipt.stop.terminalProgress.checkedInAt,check.at);
    await setup('');
    eqTime(await query('select check_in_at from rr_lease_private.detention_stop_updates'),check.at);
    await as(driver);
    await assert.rejects(apply(command('handled',1)),invalid);
    const receipt=await apply(handled);
    eqTime(receipt.stop.terminalProgress.handledAt,handled.at);
    assert.equal(receipt.stop.doneAt,null);
    assert.equal((await apply(check)).replayed,true);
    assert.equal((await apply(handled)).replayed,true);
  });

  const finish=command('complete',30);
  await t.test('documents, mail uncertainty and explicit broker clearance remain enforced',async()=>{
    await as(driver);
    await assert.rejects(apply(finish),invalid);
    await assert.rejects(apply(command('broker_ok',20)),invalid);
    await setup(`insert into public.rr_lease_documents(id,load_id,kind,is_ready,operator_visible,file_name)
      values('${bol}','${load}','bol',true,true,'fixture.pdf');
      insert into rr_lease_private.pickup_bol_filings values('${bol}','${pickup.key}');`);
    await as(driver);
    await assert.rejects(apply(finish),invalid);
    await assert.rejects(apply(command('broker_ok',20,{confirmed:true})),invalid);
    await assert.rejects(apply(command('sent:'+bol,15)),invalid);
    await setup(`insert into rr_lease_private.pickup_mail_packets values('${load}','${pickup.key}','review',1,now());
      insert into test.receipts values('${load}','${pickup.key}','${bol}','accepted');`);
    await as(driver);
    await assert.rejects(apply(command('sent:'+bol,15,{confirmed:true})),invalid);
    await assert.rejects(apply(command('broker_ok',20,{confirmed:true})),invalid);
    await assert.rejects(apply(finish),invalid);
    assert.equal(await count('rr_lease_private.driver_workflow_receipts',"action='complete' or action='broker_ok' or action like 'sent:%'"),0);
    await setup("update rr_lease_private.pickup_mail_packets set status='accepted'");
    await as(driver);
    await assert.rejects(apply(finish),invalid);
    const clearance=await apply(command('broker_ok',20,{confirmed:true}));
    eqTime(clearance.stop.terminalProgress.brokerOkAt,at(20));
    await assert.rejects(apply(command('complete',19)),invalid);
  });

  await t.test('a later saved delivery arrival survives status-only updates during replay',async()=>{
    await db.exec('begin');
    try{
      await setup(`update public.rr_lease_loads set status='picked_up',gross_cents=210000,updated_at=clock_timestamp() where id='${load}'`);
      assert.equal(await query('select workflow_route_changed_at from public.rr_lease_loads where id=$1',[load]),null);
      assert.ok(+new Date(await query('select arrival_route_changed_at from public.rr_lease_loads where id=$1',[load]))>+new Date(at(40)));
      await as(driver);
      const later={...command('arrive',40,{notifyBroker:true}),stopKey:delivery.key};
      await db.exec('savepoint unchanged_legacy');
      await assert.rejects(query('select public.rr_driver_stop_arrive_notify($1,$2,$3)',[load,delivery.key,later.at]),invalid,
        'legacy API retains its original conservative route guard');
      await db.exec('rollback to unchanged_legacy');
      const receipt=await apply(later);
      eqTime(receipt.stop.arrivedAt,later.at);
      assert.equal(receipt.stop.brokerArrivalNotice,'queued');
      assert.equal((await apply(later)).replayed,true);
      assert.equal(await count('test.notices',`load_id='${load}' and stop_key='${delivery.key}'`),1);
    }finally{await db.exec('rollback');}
  });

  await t.test('own POD status transitions preserve basis; completion replay is exactly once',async()=>{
    await setup(`update public.rr_lease_loads set status='delivered',gross_cents=200000,updated_at=clock_timestamp() where id='${load}'`);
    assert.equal(await query('select workflow_route_changed_at from public.rr_lease_loads where id=$1',[load]),null);
    await as(driver);
    const first=await apply(finish);
    eqTime(first.stop.doneAt,finish.at);
    await setup(`update public.rr_lease_loads set status='closed' where id='${load}'`);
    await as(driver);
    const again=await apply(finish);
    assert.equal(again.replayed,true);
    assert.equal(again.appliedAt,first.appliedAt);
    eqTime(again.stop.doneAt,finish.at);
    await assert.rejects(apply({...finish,id:randomUUID()}),invalid);
    assert.equal(await count('rr_lease_private.driver_stop_completions'),1);
    assert.equal(await count('rr_lease_private.driver_workflow_receipts',"action='complete'"),1);
  });

  await t.test('pickup paperwork close is timed, guarded and cannot close a later reopen',async()=>{
    await setup(`update public.rr_lease_loads set status='assigned' where id='${load}'`);
    await as(owner);
    await query('select public.rr_pickup_loading($1,$2,true)',[load,pickup.key]);
    const close={...command('pickup_close',60.1),at:new Date(Date.now()+1000).toISOString()};
    await as(driver);
    const receipt=await apply(close);
    assert.equal(receipt.stop.pickupReopened,undefined);
    await setup('');
    eqTime(await query('select closed_at from rr_lease_private.pickup_loading'),close.at);
    await as(owner);
    await query('select public.rr_pickup_loading($1,$2,true)',[load,pickup.key]);
    await setup(`update rr_lease_private.pickup_loading set opened_at=clock_timestamp()+interval '2 seconds'`);
    await as(driver);
    assert.equal((await apply(close)).replayed,true);
    await assert.rejects(apply({...close,id:randomUUID()}),invalid);
    await setup('');
    assert.equal(await query('select closed_at from rr_lease_private.pickup_loading'),null);
  });

  await t.test('route and driver changes reject stale work while preserving earlier receipts',async()=>{
    await setup(`update public.rr_lease_loads set pickup_address='Corrected pickup' where id='${load}'`);
    await as(driver);
    const route=await query('select public.rr_lease_driver_route($1)',[load]);
    assert.notEqual(route[0].workflowRouteVersion,'initial');
    await assert.rejects(apply({...command('arrive',60),stopKey:delivery.key,at:new Date(Date.now()+1000).toISOString()}),invalid);
    assert.equal((await apply(finish)).replayed,true,'existing receipt survives route edits after authorized commit');
    await setup(`update public.rr_lease_operators set driver_user_id='${other}' where id='${op}'`);
    await as(driver);
    await assert.rejects(apply(finish),denied);
    await setup(`update public.rr_lease_operators set driver_user_id='${driver}' where id='${op}'`);
    await as(driver);
    const staleDriver={...command('arrive',60),stopKey:delivery.key,at:new Date(Date.now()+2000).toISOString(),
      payload:{routeVersion:route[0].workflowRouteVersion,driverVersion:'initial'}};
    await assert.rejects(apply(staleDriver),invalid);
    assert.equal((await apply(finish)).replayed,true,'active restored actor can retrieve its original receipt');
    await setup(`update public.rr_lease_operators set company_archived_at=now() where id='${op}'`);
    await as(driver);
    await assert.rejects(apply(finish),denied);
    await setup(`update public.rr_lease_operators set company_archived_at=null where id='${op}';update auth.users set banned_until=now()+interval '1 hour' where id='${driver}'`);
    await as(driver);
    await assert.rejects(apply(finish),denied);
    await setup(`update auth.users set banned_until=null where id='${driver}'`);
  });

  await t.test('invalid payloads and device clocks have no ledger or stage effects',async()=>{
    await as(driver);
    await assert.rejects(apply({...arrival,id:randomUUID(),action:'mark_everything_done'}),invalid);
    await assert.rejects(apply({...arrival,id:randomUUID(),payload:{...arrival.payload,service_role:true}}),invalid);
    await assert.rejects(apply({...arrival,id:randomUUID(),payload:{routeVersion:null}}),invalid);
    await assert.rejects(apply({...arrival,id:randomUUID(),payload:{notifyBroker:'true'}}),invalid);
    await assert.rejects(apply({...arrival,id:randomUUID(),at:new Date(Date.now()+3600000).toISOString()}),invalid);
    await assert.rejects(apply({...arrival,id:randomUUID(),at:'infinity'}),invalid);
    assert.equal(await count('test.notices'),1);
    assert.equal(await count('rr_lease_private.driver_stop_completions'),1);
  });
});
