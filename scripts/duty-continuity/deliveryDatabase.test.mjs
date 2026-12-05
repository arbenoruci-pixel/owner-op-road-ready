import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const {PGlite}=await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE) : '@electric-sql/pglite');
const db=new PGlite();
const fixture=Array.from({length:6},(_,i)=>'21000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
const [owner,device,session,other,otherDevice,otherSession]=fixture;
const day='2025-03-13',second='2025-03-14',fp='rods-110.1.0-00000001',nextFp='rods-110.1.0-00000002';

try {
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema road_ready_private;
    grant usage on schema road_ready_private to authenticated;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key,user_id uuid);
    create function auth.uid() returns uuid language sql as $$select current_setting('device_test.owner',true)::uuid$$;
    create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('device_test.session',true))$$;
    create function public.owner_op_access_v1() returns jsonb language sql as $$select jsonb_build_object('approved',true)$$;
    create table road_ready_private.active_devices(user_id uuid primary key,device_id uuid,session_id uuid,generation bigint,receive_pending boolean);
    create table public.rr_lease_operators(carrier_user_id uuid,workspace_kind text);
    create table public.road_ready_records(user_id uuid,device_id uuid,day text,driver_id text,deleted boolean,origin text,kind text,data jsonb);`);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261206050000_confirmed_duty_repair_jobs.sql',import.meta.url),'utf8'));
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
  for(const [o,d,s] of [[owner,device,session],[other,otherDevice,otherSession]]) {
    await q('insert into auth.users values ($1)',[o]);
    await q('insert into auth.sessions values ($1,$2)',[s,o]);
    await q('insert into road_ready_private.active_devices values ($1,$2,$3,7,false)',[o,d,s]);
    await q("insert into public.rr_lease_operators values ($1,'carrier')",[o]);
  }
  const before={id:'status-A',status:'SB',startMin:900,endMin:910};
  const after={id:'status-B',status:'ON',startMin:400,endMin:450};
  for(const [d,f,row] of [[day,fp,before],[second,nextFp,after]]) {
    const archived={...row};
    delete archived.id;
    for (const [kind,value] of [['duty_events',row],['signatures',{signed:true,certifiedFingerprint:f,certifiedContent:{day:d,homeTimezone:'America/New_York',events:[archived]}}]]) {
      await q("insert into public.road_ready_records values ($1,$2,$3,'driver_primary',false,'device',$4,$5::jsonb)",[owner,device,d,kind,JSON.stringify(value)]);
    }
  }
  const signatures={[day]:fp,[second]:nextFp};
  function candidate(d='2025-03-13',startMin=910,endMin=1440,status='SB') {
    return {id:['driver_primary',d,startMin,endMin,before.id,after.id].join('|'),day:d,startMin,endMin,status,
      anchorDay:day,anchorId:before.id,nextDay:second,nextId:after.id};
  }
  const list=[candidate(),candidate(second,0,400)];
  const packet=(candidates=list,overrides={})=>({version:1,driverId:'driver_primary',candidates,signatures,...overrides});
  const queue=async(p,g=7)=>(await q('select road_ready_private.queue_duty_repair_v1($1,$2,$3,$4::jsonb,$5) v',
    [owner,device,g,JSON.stringify(p),'Driver confirmed last selected status continued until the next transition.']))[0].v;
  const login=async(o=owner,s=session)=>{ await db.exec('reset role;set role authenticated');await q("select set_config('device_test.owner',$1,false),set_config('device_test.session',$2,false)",[o,s]); };
  const pending=async(d=device,g=7)=>(await q('select public.rr_pending_duty_repair_v1($1,$2) v',[d,g]))[0].v;
  const ack=async(job,status,receipt,d=device,g=7)=>(await q('select public.rr_ack_duty_repair_v1($1,$2,$3,$4,$5::jsonb) v',[d,g,job,status,JSON.stringify(receipt)]))[0].v;
  const canonicalRows=()=>q('select * from public.road_ready_records order by day,kind');
  const originals=await canonicalRows();
  await assert.rejects(queue(packet(),8),/current carrier/);
  await assert.rejects(queue(packet([])),/specified duty intervals/);
  await assert.rejects(queue(packet(list,{driverId:'co-driver'})),/Invalid duty repair/);
  await assert.rejects(queue(packet(list,{signatures:{...signatures,[day]:nextFp}})),/signed source/);
  await assert.rejects(queue(packet(list,{signatures:{[day]:fp}})),/lacks its source/);
  await assert.rejects(queue(packet([candidate(day,902,935)])),/overlaps signed/);
  await assert.rejects(queue(packet([candidate(day,910,1000,'OFF')])),/anchor changed/);
  await assert.rejects(queue(packet([candidate(day,910,1000),candidate(day,990,1020)])),/overlapping repair/);
  await assert.rejects(queue(packet([candidate(),candidate()])),/Duplicate/);
  const id=await queue(packet());
  assert.equal(await queue(packet()),id);
  const clipped=packet([candidate(day,910,1000)]);
  const clippedId=await queue(clipped);
  assert.notEqual(id,clippedId);
  await login();
  assert.equal((await pending()).id,id);
  assert.deepEqual((await pending()).manifest,packet());
  await assert.rejects(q('select * from road_ready_private.duty_repair_jobs'),/permission denied/);
  await assert.rejects(queue(packet()),/permission denied/);
  await assert.rejects(pending(device,6),/Current active logbook/);
  await assert.rejects(pending(otherDevice),/Current active logbook/);
  await login(other,otherSession);
  assert.equal(await pending(otherDevice),null);
  await assert.rejects(ack(id,'applied',{candidateIds:list.map(c=>c.id)},otherDevice),/no rows/);
  await login(owner,otherSession);
  await assert.rejects(pending(),/Current driver session/);
  await login();
  const receipt={candidateIds:list.map(c=>c.id)};
  await assert.rejects(ack(id,'applied',{candidateIds:[list[0].id]}),/exact requested candidate IDs/);
  await assert.rejects(ack(id,'applied',{candidateIds:[list[0].id,list[0].id]}),/exact requested candidate IDs/);
  await assert.rejects(ack(id,'conflict',{reason:' '}),/Missing conflict/);
  await db.exec('reset role');
  await q('update road_ready_private.active_devices set receive_pending=true where user_id=$1',[owner]);
  await login();
  await assert.rejects(ack(id,'applied',receipt),/Current active logbook/);
  await db.exec('reset role');
  await q('update road_ready_private.active_devices set receive_pending=false where user_id=$1',[owner]);
  await login();
  assert.equal((await ack(id,'applied',receipt)).status,'applied');
  assert.equal((await ack(id,'applied',receipt)).status,'applied');
  await assert.rejects(ack(id,'conflict',{reason:'modified'}),/cannot be replaced/);
  assert.equal((await pending()).id,clippedId);
  const conflict={reason:'Local original no longer matches the reviewed duty.'};
  assert.equal((await ack(clippedId,'conflict',conflict)).status,'conflict');
  assert.equal((await ack(clippedId,'conflict',conflict)).status,'conflict');
  assert.equal(await pending(),null);
  await db.exec('reset role;set role anon');
  await assert.rejects(pending(),/permission denied/);
  await db.exec('reset role;set role service_role');
  await assert.rejects(pending(),/permission denied/);
  await db.exec('reset role');
  assert.deepEqual(await canonicalRows(),originals);
  console.log('PASS — private delivery gates exact signed gaps, active carrier device, generation, owner, immutable receipts and duplicate staging; all original records untouched');
} finally {
  await db.close();
}
