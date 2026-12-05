import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test, before, beforeEach, after} from 'node:test';
import {pathToFileURL} from 'node:url';

const {PGlite}=await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE) : '@electric-sql/pglite');
const db=new PGlite();
const uuid=n=>'00000075-0000-4000-8000-'+String(n).padStart(12,'0');
const [owner,other,unbound,device,otherDevice,session,otherSession,unboundSession,freshSession,freshDevice]=Array.from({length:10},(_,i)=>uuid(i+1));
const rpc='public.rr_recovery_device_v1(uuid)';
const run=(sql,args=[])=>db.query(sql,args);
const rows=async(sql,args)=> (await run(sql,args)).rows;
const reset=()=>db.exec('reset role');
async function login(uid=owner,sid=session,role='authenticated') {
  await reset();
  assert.ok(['authenticated','anon','service_role'].includes(role));
  await db.exec('set role '+role);
  await run("select set_config('probe.uid',$1,false),set_config('probe.sid',$2,false)",[uid || '',sid || '']);
}
const observe=async(d=device)=>(await rows('select public.rr_recovery_device_v1($1) as value',[d]))[0].value;
const denied=fn=>assert.rejects(fn,error=>error.code==='42501');
const expected=(u=owner,s=session,d=device,g=19,receive=false)=>({active:true,uid:u,sid:s,deviceId:d,generation:g,receive});

async function inventory() {
  await reset();
  return {
    holders:await rows('select * from road_ready_private.active_devices order by user_id'),
    bindings:await rows('select * from road_ready_private.device_sessions order by user_id,session_id'),
    sessions:await rows('select * from auth.sessions order by id'),
    approvals:await rows('select * from probe.approvals order by user_id'),
  };
}
before(async()=>{
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema road_ready_private; create schema probe;
    create table probe.approvals(user_id uuid primary key, approved boolean);
    create function auth.uid() returns uuid stable language sql as
        $$select nullif(current_setting('probe.uid',true),'')::uuid$$;
    create function auth.jwt() returns jsonb stable language sql as
        $$select jsonb_strip_nulls(jsonb_build_object('session_id',nullif(current_setting('probe.sid',true),'')))$$;
    create function public.owner_op_access_v1() returns jsonb stable language sql as
        $$select jsonb_build_object('approved',approved) from probe.approvals where user_id=auth.uid()$$;
    create table auth.sessions(id uuid primary key,user_id uuid not null);
    create table road_ready_private.active_devices(
        user_id uuid primary key,device_id uuid not null,session_id uuid,generation bigint not null default 0,
        receive_pending boolean not null default false,activated_at timestamptz not null default now());
    create table road_ready_private.device_sessions(
        user_id uuid not null,session_id uuid not null,device_id uuid not null,primary key(user_id,session_id));
    alter table road_ready_private.active_devices enable row level security;
    alter table road_ready_private.device_sessions enable row level security;
    revoke all on schema road_ready_private from public,anon,authenticated,service_role;
  `);
  await db.exec(await readFile(new URL('../../supabase/migrations/20261206070000_observe_established_recovery_device.sql',import.meta.url),'utf8'));
});
beforeEach(async()=>{
  await reset();
  await db.exec('truncate probe.approvals,auth.sessions,road_ready_private.active_devices,road_ready_private.device_sessions');
  for (const [u,s,d,g] of [[owner,session,device,19],[other,otherSession,otherDevice,47],[unbound,unboundSession,null,0]]) {
    await run('insert into probe.approvals values ($1,true)',[u]);
    await run('insert into auth.sessions values ($1,$2)',[s,u]);
    if (d) {
      await run('insert into road_ready_private.active_devices(user_id,device_id,session_id,generation) values ($1,$2,$3,$4)',[u,d,s,g]);
      await run('insert into road_ready_private.device_sessions values ($1,$2,$3)',[u,s,d]);
    }
  }
});
after(()=>db.close());

test('binding check returns only its defined fields and preserves all holder and enrollment records',async()=>{
  const original=await inventory();
  await login();
  for (let i=0;i<2;i++) assert.deepEqual(await observe(),expected());
  assert.deepEqual(await inventory(),original);
});
test('matching owner with an unbound, different-owner or new installation learns no holder details',async()=>{
  const original=await inventory();
  for (const [u,s,d] of [[owner,session,otherDevice],[other,otherSession,device],
    [owner,session,freshDevice],[unbound,unboundSession,device],[unbound,unboundSession,freshDevice]]) {
    await login(u,s);
    assert.deepEqual(await observe(d),{active:false});
  }
  assert.deepEqual(await inventory(),original);
});
test('withdrawn, missing and null owner approvals all deny an otherwise matching installation',async()=>{
  for (const sql of ['update probe.approvals set approved=false where user_id=$1',
    'update probe.approvals set approved=null where user_id=$1','delete from probe.approvals where user_id=$1']) {
    await reset();await run(sql,[owner]);
    const before=await inventory();
    await login();await denied(()=>observe());await denied(()=>observe(otherDevice));
    assert.deepEqual(await inventory(),before);
  }
});
test('a missing identity or device, a foreign session and a revoked session cannot inspect or change bindings',async()=>{
  const original=await inventory();
  for (const [u,s,d] of [[null,session,device],[owner,null,device],[owner,session,null],[owner,otherSession,device],[owner,freshSession,device]]) {
    await login(u,s);await denied(()=>observe(d));
  }
  assert.deepEqual(await inventory(),original);
  await run('delete from auth.sessions where id=$1',[session]);
  const revoked=await inventory();
  await login();await denied(()=>observe());assert.deepEqual(await inventory(),revoked);
});
test('a new valid session cannot claim an existing phone; after handoff each session sees only its current binding',async()=>{
  await run('insert into auth.sessions values ($1,$2)',[freshSession,owner]);
  const before=await inventory();
  await login(owner,freshSession);assert.deepEqual(await observe(),{active:false});
  assert.deepEqual(await inventory(),before);
  await run('update road_ready_private.active_devices set session_id=$1,device_id=$2,generation=20,receive_pending=true where user_id=$3',[freshSession,freshDevice,owner]);
  const transferred=await inventory();
  await login(); assert.deepEqual(await observe(),{active:false});assert.deepEqual(await observe(freshDevice),{active:false});
  await login(owner,freshSession);assert.deepEqual(await observe(),{active:false});
  assert.deepEqual(await observe(freshDevice),expected(owner,freshSession,freshDevice,20,true));
  assert.deepEqual(await inventory(),transferred);
  await run('update road_ready_private.active_devices set receive_pending=false where user_id=$1',[owner]);
  const received=await inventory();
  await login(owner,freshSession);assert.deepEqual(await observe(freshDevice),expected(owner,freshSession,freshDevice,20,false));
  assert.deepEqual(await inventory(),received);
});
test('zero or invalid generation never registers or changes a holder',async()=>{
  for (const generation of [0,-1]) {
    await reset();
    await run('update road_ready_private.active_devices set generation=$1 where user_id=$2',[generation,owner]);
    const before=await inventory();
    await login();assert.deepEqual(await observe(),{active:false});assert.deepEqual(await inventory(),before);
  }
});
test('RPC has stable read semantics, a fixed search path and execution only for the intended client role',async()=>{
  const [contract]=await rows(`select p.provolatile as volatility,p.proconfig as config,p.prosecdef as definer,
    exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE') as public_execute
    from pg_proc p where p.oid=$1::regprocedure`,[rpc]);
  assert.equal(contract.volatility,'s');assert.equal(contract.definer,true);assert.equal(contract.public_execute,false);
  assert.ok(contract.config.includes('search_path=""'));
  for (const role of ['anon','service_role','authenticated']) {
    const [priv]=await rows("select has_function_privilege($1,$2,'EXECUTE') as allowed",[role,rpc]);
    assert.equal(priv.allowed,role==='authenticated');
  }
  const before=await inventory();
  for (const role of ['anon','service_role']) {await login(owner,session,role);await denied(()=>observe());}
  assert.deepEqual(await inventory(),before);
});
