// PGlite only. Use production route, completion and detention SQL, with
// minimal fixtures for external mail providers and operator membership.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
function between(sql,start,end){
  const a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return sql.slice(a,b);
}
test('reopening a pickup only changes paperwork, and expires as the trip advances',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,admin,other,op,load,bol]=Array.from({length:7},()=>randomUUID());
  const terminal=await migration('20261205010000_driver_terminal_steps');
  const stops=await migration('20261128192000_driver_route_stops');
  const as=user=>db.exec(`reset role;set role authenticated;set request.actor='${user}';`);
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const route=()=>query('select public.rr_lease_driver_route($1)',[load]);
  const setOpen=(open,stop=first)=>query('select public.rr_pickup_loading($1,$2,$3)',[load,stop,open]);
  const detention=()=>query('select count(*)::int from rr_lease_private.detention_stops($1,$2)',[load,driver]);
  const denied={code:'42501'},unavailable={code:'22023'};
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.actor',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,workspace_kind text,carrier_user_id uuid,driver_user_id uuid,
      company_archived_at timestamptz,arrival_driver_changed_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,status text,steps jsonb,
      pickup_address text,delivery_address text,pickup_number text,delivery_number text,pickup_at timestamptz,
      delivery_at timestamptz,pickup_timezone text,delivery_timezone text,broker_rules jsonb,final_pod_id uuid);
    create table public.rr_lease_documents(id uuid,load_id uuid,kind text,file_name text,created_at timestamptz,is_ready boolean,operator_visible boolean);
    create table public.rr_lease_mail_events(document_id uuid,rejected_at timestamptz);
    create table rr_lease_private.pod_addenda(load_id uuid,document_id uuid,file_name text);
    create table rr_lease_private.pickup_bol_filings(document_id uuid,stop_key text);
    create table rr_lease_private.ratecon_test_loads(load_id uuid);
    create table rr_lease_private.detention_stop_updates(arrival_id uuid,check_in_at timestamptz,contacted_at timestamptz);
    create table rr_lease_private.driver_stop_arrivals(
      id uuid default gen_random_uuid(),load_id uuid,stop_key text,kind text,arrived_at timestamptz,reported_at timestamptz,
      actor uuid,carrier_user_id uuid,sole_legacy boolean);
    create function rr_lease_private.pickup_bol_recipient(public.rr_lease_loads) returns text language sql as $$select null::text$$;
    create function rr_lease_private.detention_notice_minutes(jsonb,jsonb,jsonb) returns integer language sql as $$select null::integer$$;
    create function rr_lease_private.add_arrival_state(uuid,jsonb) returns jsonb language sql as $$select $2$$;
    create function rr_lease_private.company_access(uuid,uuid) returns boolean language sql as $$select $1=$2 or $2='${admin}'::uuid$$;
    ${between(stops,'create table rr_lease_private.driver_stop_completions','create function public.rr_lease_driver_route')}
    ${between(terminal,'create table rr_lease_private.terminal_stop_progress','create function rr_lease_private.start_terminal_stop')}
    ${between(terminal,'create function rr_lease_private.terminal_stop_rules','-- Keep a driver').replaceAll('o.carrier_user_id=auth.uid()','rr_lease_private.company_access(o.carrier_user_id,auth.uid())')}
    ${between(terminal,'create or replace function rr_lease_private.detention_stops','create or replace function public.rr_update_driver_detention')}
    revoke all on function public.rr_lease_driver_route(uuid) from public;
    grant execute on function public.rr_lease_driver_route(uuid) to authenticated;
    insert into public.rr_lease_operators values ('${op}','leased','${owner}','${driver}',null,null);
    insert into public.rr_lease_loads(id,operator_id,load_type,status,steps) values
      ('${load}','${op}','FREIGHT','assigned','[{"kind":"pickup","id":"one"},{"kind":"pickup","id":"two"}]');
    insert into public.rr_lease_documents values ('${bol}','${load}','bol','first.jpeg',now(),true,true);
  `);
  await as(driver);
  const [first,second,delivery]=(await route()).map(s=>s.key);
  await db.exec(`
    reset role;
    insert into rr_lease_private.pickup_bol_filings values ('${bol}','${first}');
    insert into rr_lease_private.driver_stop_arrivals(load_id,stop_key,kind,arrived_at,reported_at,actor,carrier_user_id)
      values ('${load}','${first}','pickup',now()-interval '3 hours',now()-interval '3 hours','${driver}','${owner}');
  `);
  assert.equal(await detention(),1);
  await db.exec(`
    insert into rr_lease_private.terminal_stop_progress(load_id,stop_key,checked_in_at,handled_at)
      values ('${load}','${first}',now()-interval '3 hours',now()-interval '2 minutes');
    insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values ('${load}','${first}','${driver}');
  `);
  const original=await route();
  assert.equal(original[0].bolFiles[0].id,bol);
  assert.equal(await detention(),0);
  await db.exec(await migration('20261206235900_pickup_loading'));
  assert.deepEqual(await route(),original);
  for(const role of ['anon','service_role']){
    await db.exec('reset role;set role '+role);
    await assert.rejects(setOpen(true),denied);
    await assert.rejects(route(),denied);
  }
  await as(other);
  assert.deepEqual(await route(),[]);
  await assert.rejects(setOpen(true),denied);
  await assert.rejects(setOpen(false),denied);
  await as(admin);
  assert.deepEqual(await route(),original);
  await assert.rejects(setOpen(true),denied);
  await as(driver);
  await assert.rejects(setOpen(true),denied);
  await as(owner);
  await assert.rejects(setOpen(null),unavailable);
  for(const key of [second,delivery,'stale'])await assert.rejects(setOpen(true,key),unavailable);
  assert.equal(await setOpen(true),true);
  assert.equal(await setOpen(true),true);
  await as(driver);
  assert.deepEqual(await route(),[{...original[0],pickupReopened:true},...original.slice(1)]);
  await assert.rejects(db.query('select * from rr_lease_private.pickup_loading'),denied);
  await db.exec('reset role');
  assert.equal(await detention(),0);
  await as(driver);
  assert.equal(await setOpen(false),true);
  assert.equal(await setOpen(false),true);
  assert.deepEqual(await route(),original);
  await db.exec("reset role;update public.rr_lease_loads set status='picked_up'");
  await as(owner);
  assert.equal(await setOpen(true),true);
  assert.equal(await setOpen(false),true);
  assert.equal(await setOpen(true),true);
  for(const change of [
    "update public.rr_lease_loads set status='delivered'",
    "update public.rr_lease_loads set final_pod_id=gen_random_uuid()",
    "update public.rr_lease_operators set company_archived_at=now()",
    `insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values ('${load}','${second}','${driver}')`,
    `insert into rr_lease_private.driver_stop_pods values (gen_random_uuid(),'${load}','${delivery}',now())`,
    `insert into rr_lease_private.driver_stop_arrivals(load_id,stop_key,kind,arrived_at) values ('${load}','${second}','pickup',now()-interval '1 hour')`
  ]){
    await db.exec('reset role;begin;'+change);
    await as(owner);
    assert.equal('pickupReopened' in (await route())[0],false);
    await assert.rejects(setOpen(true),e=>['22023','42501'].includes(e.code));
    await db.exec('rollback');
  }
});
