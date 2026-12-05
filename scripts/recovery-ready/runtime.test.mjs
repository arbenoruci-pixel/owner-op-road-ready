import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';

// Import the materialized ES modules, including the real device session
// singleton. Only external SDK, browser storage and their I/O are replaced.
const directory=mkdtempSync(join(tmpdir(),'rr-observe-device-'));
const raw=p=>readFileSync(p,'utf8');
const compiled='lib/owner-op-cloud/';
mkdirSync(join(directory,compiled),{recursive:true});
mkdirSync(join(directory,'lib/local-db'),{recursive:true});
writeFileSync(join(directory,'package.json'),'{"type":"module"}');
for(const name of ['confirmedDutyDelivery.js','deviceSessionV110463.js','recoveryAccess.js'])copyFileSync(compiled+name,join(directory,compiled+name));
const archiveInstalled=raw(compiled+'confirmedDutyDelivery.js').includes("from './recoveryArchiveHistory.js'");
for(const name of ['confirmedDutyDeliveryCore.js','exactManualDuty.js',...(archiveInstalled?['recoveryArchiveHistory.js']:[])])writeFileSync(join(directory,compiled+name),
 'export * from '+JSON.stringify(pathToFileURL(resolve(compiled+name)).href)+';');
function adapter(file,source){writeFileSync(join(directory,file),'const io=globalThis.__recoveryTest;\n'+source);}
adapter(compiled+'client.js','export const cloudClient=()=>io.client,cloudSession=async()=>io.session;');
adapter(compiled+'mirrorCoreV110450.js','export const bounded=p=>Promise.resolve(p);');
adapter(compiled+'accountSyncV110455.js','export const accountStatus=()=>({phase:io.phase});');
adapter(compiled+'accountCoreV110455.js','export const canonical=v=>JSON.stringify(v);');
adapter(compiled+'logbookHandoffDays.js','export const queueDayChanges=async()=>{io.dayWrites++;};');
adapter('lib/local-db/dexie.js','export const getOwnerOpDb=()=>io.db;');
adapter('lib/local-db/appState.js',"export const APP_STATE_KEY='app',flushAppSnapshots=async()=>{};");
const win=new EventTarget(),dom=new EventTarget();
dom.visibilityState='visible';dom.activeElement=null;dom.querySelector=()=>null;
const keyDevice='owner-op-cloud-mirror-v1:device',ownerKey='owner-op-account-data-owner-v1';
const device='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222',sid='33333333-3333-4333-8333-333333333333';
const gen=8,id='44444444-4444-4444-8444-444444444444',day='2023-06-02',prev='2023-06-01';
const bind=new Map([[keyDevice,device],[ownerKey,owner]]),meta=new Map(),snapshots=new Map();
const nav={onLine:true,locks:{request:async(_key,_opts,fn)=>fn({})}};
const storage={getItem:k=>bind.get(k)??null,setItem:(k,v)=>{bind.set(k,v);},removeItem:k=>bind.delete(k)};
for(const [name,value] of Object.entries({window:win,document:dom,navigator:nav,localStorage:storage,location:{pathname:'/logbook-recovery',hash:'#confirmed-duty'}}))
  Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
const table=map=>({
  async get(k){return structuredClone(map.get(k));},async put(v){map.set(v.key,structuredClone(v));},
  async add(v){if(map.has(v.key))throw Error('duplicate');map.set(v.key,structuredClone(v));},
  where(){return {startsWith(prefix){return {primaryKeys:async()=>[...map.keys()].filter(k=>k.startsWith(prefix))};}};}
});
function state(){return {activeDriverId:'driver_primary',currentStatus:'OFF',view:'dot',sheet:'old-edit',selectMode:true,homeTerminalTimeZone:'America/Chicago',
 eventsByDay:{[prev]:[{id:'prev',status:'OFF',startMin:5,endMin:1440,city:'Sample',state:'IL'}],
 [day]:[{id:'target',status:'OFF',startMin:0,endMin:70,city:'Sample',state:''},{id:'next',status:'ON',startMin:70,endMin:80,city:'Sample',state:'IL'}]}};}
const refs=(day,id,status,startMin,endMin)=>({day,id,status,startMin,endMin});
const manifest={version:2,driverId:'driver_primary',kind:'missing_state',day,startMin:0,endMin:70,status:'OFF',
 before:refs(prev,'prev','OFF',5,1440),after:refs(day,'next','ON',70,80),targetId:'target',city:'Sample',state:'IL',
 signatures:{[day]:null,[prev]:null},reason:'Confirmed state in two neighboring original entries.'};
const io=globalThis.__recoveryTest={
 session:{user:{id:owner},access_token:'a.'+Buffer.from(JSON.stringify({session_id:sid})).toString('base64url')+'.b'},
 phase:'idle',dayWrites:0,active:true,receive:false,gen,pending:false,acks:0,calls:[],
 db:{sync_meta:table(meta),app_snapshots:table(snapshots),transaction:async(...args)=>args.at(-1)()},
 client:{auth:{onAuthStateChange(fn){io.authListener=fn;return {data:{subscription:{unsubscribe(){}}}};}},
 async rpc(name,args){
  io.calls.push(name);
  if(name==='road_ready_active_device_v1'){
    assert.equal(args.p_takeover,false);return {data:{active:true,generation:gen,receive:false}};
  }
  assert.equal(args.p_device,device);
  if(name==='rr_recovery_device_v1')return {data:io.active ? {active:true,generation:io.gen,receive:io.receive,sid,uid:owner,deviceId:device}:{active:false}};
  assert.equal(args.p_generation,gen);
  if(name==='rr_pending_duty_repair_v1'){if(io.beforePending)io.beforePending();return {data:null};}
  if(name==='rr_pending_exact_manual_duty_v1')return {data:io.pending?{id,manifest,createdAt:'2023-06-03T12:00:00Z'}:null};
  if(name==='rr_ack_exact_manual_duty_v1'){assert.ok(snapshots.get('app').state.eventsByDay[day][0].state==='IL');io.pending=false;io.acks++;return {data:{id,status:'applied'}};}
  throw Error('Unexpected RPC '+name);
 }}
};
let live=state();
win.__rrAccountState=()=>live;win.addEventListener('road-ready-account-apply',e=>{live=e.detail;});
const load=name=>import(pathToFileURL(join(directory,compiled+name)).href);
const deviceSession=await load('deviceSessionV110463.js'),runtime=await load('confirmedDutyDelivery.js'),access=await load('recoveryAccess.js');
const run=()=>runtime.checkConfirmedDutyDelivery({applyHere:true});
function reset(){
 io.active=true;io.receive=false;io.gen=gen;io.pending=false;io.phase='idle';io.calls.length=0;io.beforePending=null;
 io.acks=0;io.dayWrites=0;live=state();meta.clear();snapshots.clear();snapshots.set('app',{key:'app',state:structuredClone(live)});
 bind.clear();bind.set(keyDevice,device);bind.set(ownerKey,owner);dom.activeElement=null;dom.visibilityState='visible';dom.querySelector=()=>null;
 nav.onLine=true;win.dispatchEvent(new Event('pagehide'));assert.equal(deviceSession.deviceSessionStatus(),null);
}
try{
 await test('cold confirmed recovery observes an existing lease without activating, verifies a stale-screen stationary snapshot and applies exactly once',async()=>{
  reset();io.pending=true;bind.set('road-ready-device-login-v1',sid);
  assert.equal(deviceSession.deviceSessionStatus(),null);
  const before=structuredClone(live);const result=await run();
  assert.equal(result.status,'applied');assert.equal(io.acks,1);assert.equal(io.dayWrites,1);
  assert.equal(deviceSession.deviceSessionStatus(),null,'independent manual page never claims or primes the normal device writer');
  assert.ok(io.calls.filter(x=>x==='rr_recovery_device_v1').length>=3);assert.ok(!io.calls.includes('road_ready_active_device_v1'));
  assert.equal(bind.get('road-ready-device-login-v1'),sid);assert.equal(live.eventsByDay[day][0].state,'IL');
  const backup=[...snapshots.keys()].find(k=>k.endsWith(':before'));assert.deepEqual(snapshots.get(backup).state,before);
  assert.deepEqual(await run(),{status:'empty'});assert.equal(io.acks,1);assert.equal(io.dayWrites,1);
 });
 if(archiveInstalled)await test('a confirmed exact edit crosses a verified records-complete checkpoint and keeps its archive audit receipt',async()=>{
  reset();io.pending=true;const key=deviceSession.HANDOFF_KEY;
  const journal={uid:owner,generation:gen-1,records:false,archive:true};
  meta.set(key,{key,value:journal});
  const base={uid:owner,revision:3,records:{a:1},remoteRecords:{day:{}}};
  const baseline='account-sync-v110455:base';
  assert.equal((await run()).reason,'archive_pending');assert.equal(io.acks,0);
  meta.set(baseline,{key:baseline,value:base});
  assert.equal((await run()).status,'applied');assert.equal(io.acks,1);
  const transfer=meta.get(key).value;
  assert.equal(transfer.archive,true);assert.equal(transfer.records,false);assert.equal(transfer.generation,journal.generation);
  assert.deepEqual(transfer.confirmedAuditEntries,[{id,day}]);assert.deepEqual(new Set(transfer.confirmedHistoryDays),new Set([prev,day]));
  assert.deepEqual(await run(),{status:'empty'});assert.equal(io.dayWrites,1);
 });
 await test('normal cold gate hydrates the real device module and pagehide invalidates it; direct recovery still performs observation',async()=>{
  reset();assert.equal((await deviceSession.verifyDeviceSession()).active,true);assert.equal(deviceSession.deviceSessionStatus().sid,sid);
  assert.deepEqual(io.calls,['road_ready_active_device_v1']);win.dispatchEvent(new Event('pagehide'));assert.equal(deviceSession.deviceSessionStatus(),null);
  assert.deepEqual(await run(),{status:'empty'});assert.equal(io.calls.filter(c=>c==='road_ready_active_device_v1').length,1);
 });
 await test('explicit readiness reasons preserve all active driving, live editor, handoff and holder guards',async()=>{
  for(const [why,mutate] of [
    ['wrong_device',()=>{io.active=false;}],['wrong_device',()=>bind.delete(keyDevice)],['owner',()=>bind.delete(ownerKey)],['owner',()=>bind.set(ownerKey,'other')],
    ['owner',()=>bind.set(ownerKey,JSON.stringify(owner))],['owner',()=>meta.set('account-sync-v110455:base',{value:{uid:'other'}})],
    ['owner',()=>meta.set('owner-op-record-sync-v1:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:stamp',{value:{}})],['driver',()=>{live.activeDriverId='team';}],['handoff',()=>{io.receive=true;}],
    ['journal',()=>meta.set(deviceSession.HANDOFF_KEY,{value:{uid:owner,generation:gen,archive:true}})],
    ['journal',()=>meta.set(deviceSession.HANDOFF_KEY,{value:{uid:owner,generation:gen+1,records:false,archive:true}})],
    ['journal',()=>meta.set(deviceSession.HANDOFF_KEY,{value:{uid:owner,generation:'8',records:false,archive:false}})],
    ['records_pending',()=>meta.set(deviceSession.HANDOFF_KEY,{value:{uid:owner,generation:gen-1,records:true,archive:true}})],
    ['owner',()=>meta.set(deviceSession.HANDOFF_KEY,{value:{uid:'other',generation:gen,records:false,archive:true}})],
    ['driving',()=>{live.currentStatus='D';}],['driving',()=>{live.manualDrivingSession={active:true};}],['driving',()=>{live.gpsTrip={status:'active'};}],
    ['editor',()=>{dom.activeElement={matches:()=>true};}],['editor',()=>{dom.querySelector=()=>({});}],['hidden',()=>{dom.visibilityState='hidden';}],
    ['offline',()=>{nav.onLine=false;}],['account_conflict',()=>{io.phase='conflict';}],['sync',()=>{io.phase='syncing';}],
  ]){
    reset();io.pending=true;mutate();assert.deepEqual(await run(),{deferred:true,reason:why});
    assert.equal(io.dayWrites,0);assert.equal(io.acks,0);assert.ok(!io.calls.includes('rr_pending_duty_repair_v1'));
  }
 });
 await test('missing primary owner key requires two existing corroborating records, with zero writes or owner rebinding',async()=>{
  reset();bind.delete(ownerKey);const base='account-sync-v110455:base',stamp='owner-op-record-sync-v1:';
  meta.set(base,{value:{uid:owner,revision:4,records:{a:1}}});assert.equal((await run()).reason,'owner');
  meta.set(stamp+'correction:non-owner-receipt',{value:{}});assert.equal((await run()).reason,'owner');
  meta.set(stamp+owner+':sync',{value:{}});assert.deepEqual(await run(),{status:'empty'});assert.equal(bind.has(ownerKey),false);
  meta.set(stamp+'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:sync',{value:{}});assert.equal((await run()).reason,'owner');assert.equal(io.dayWrites,0);
 });
 await test('real lock contention and persisted-versus-displayed race leave correction pending without an acknowledgement',async()=>{
  reset();io.pending=true;const before=nav.locks.request;
  nav.locks.request=async(key,opts,cb)=>key==='road-ready-recovery-storage'?cb(null):cb({});
  assert.equal((await run()).reason,'locked');nav.locks.request=before;
  let changed=false;io.beforePending=()=>{if(!changed){live={...live,extra:1};changed=true;}};
  assert.equal((await run()).reason,'snapshot');assert.equal(io.dayWrites,0);assert.equal(io.acks,0);
 });
 await test('auth gate default stays intact and explicit recovery-only device gate cannot launch ordinary activation',async()=>{
  reset();const auth=raw('source/src/modules/auth/AuthGate.jsx'),gate=raw('source/src/modules/cloud/RecoveryDeviceGate.jsx');
  assert.ok(auth.includes('DeviceGate=DeviceSessionGate'));assert.ok(auth.includes('<DeviceGate>{children}</DeviceGate>'));
  assert.ok(gate.includes('observeRecoveryDevice'));assert.ok(!gate.includes('verifyDeviceSession'));
  location.hash='';assert.equal((await access.observeRecoveryDevice()).reason,'route');location.hash='#confirmed-duty';
 });
}finally{rmSync(directory,{recursive:true,force:true});}
