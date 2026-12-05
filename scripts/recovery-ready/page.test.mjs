import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {confirmedRecoveryFlow} from './confirmedPage.js';

function fixture(results, book={activeDriverId:'driver_primary', sheet:{type:'old'}, selectMode:true}) {
  const host=new EventTarget(), page=new EventTarget();
  const timers=new Map(), statuses=[], paths=[], calls=[];
  let id=0;
  Object.assign(host,{
    navigator:{onLine:true},
    setTimeout(fn,ms){timers.set(++id,{fn,ms});return id;},
    clearTimeout(id){timers.delete(id);},
  });
  page.visibilityState='visible';
  const flow=confirmedRecoveryFlow({
    host,page,readBook:async()=>typeof book==='function'?book():book,show:status=>statuses.push(status),navigate:path=>paths.push(path),
    check:async options=>{
      calls.push(options);
      assert.deepEqual(options,{applyHere:true});
      assert.equal(host.__rrAccountState(),book);
      if(!results.length) throw Error('unexpected extra attempt');
      const result=results.shift();
      return typeof result==='function'?result():result;
    },
  });
  return {host,page,flow,timers,statuses,paths,calls,last:()=>statuses.at(-1),async tick(){
    assert.equal(timers.size,1);
    const [key,{fn,ms}]=[...timers][0];
    timers.delete(key);
    await fn();
    return ms;
  }};
}

test('lock contention is explained, polling stops, manual retry can verify an empty phone queue',async()=>{
  const w=fixture([...Array.from({length:4},()=>({deferred:true,reason:'locked'})),{status:'empty'}]);
  await w.flow.retry();
  assert.match(w.last().text,/dritare tjetër/);
  for(const ms of [2000,5000,10000]) assert.equal(await w.tick(),ms);
  assert.match(w.last().text,/Kontrolli automatik u ndal/);
  assert.equal(w.timers.size,0);
  await w.flow.retry();
  assert.match(w.last().text,/S’ka korrigjime në pritje/);
  assert.ok(w.last().review && w.last().done);
  assert.deepEqual(w.paths,[]);
  w.flow.stop();
});

test('four distinct acknowledgements and one stale request show separate counts',async()=>{
  const results=[{status:'conflict',jobId:'old',error:'private conflict detail',more:true},
    ...['a','b','b','c','d'].map((jobId,i)=>({status:'applied',jobId,more:i<4}))];
  const book={currentStatus:'OFF',sheet:{type:'stale selector'},selectMode:true};
  const original=structuredClone(book),w=fixture(results,book);
  await w.flow.retry();
  while(!w.last().done) assert.equal(await w.tick(),250);
  assert.equal(w.last().text,'4 kërkesa u ruajtën në këtë telefon. 1 kërkesë mbeti për kontroll.');
  assert.deepEqual(w.paths,[]);
  assert.deepEqual(book,original);
  assert.equal(w.last().review,true);
  w.flow.stop();
});

test('actionable blockers, unknown replies and unavailable snapshots do not announce success',async()=>{
  for(const [reason,phrase] of Object.entries({
    offline:'pa internet',hidden:'Kthehu te kjo faqe',wrong_device:'telefonin aktiv',
    owner:'llogarinë e pronarit',storage:'Kopja e logbook-ut',handoff:'Transferimi',driving:'vozitje aktive',
    records_pending:'të dhënat e logbook-ut',archive_pending:'Historiku i ruajtur',journal:'sesionin aktiv',driver:'shoferin kryesor',editor:'editim',account_conflict:'njoftimin e llogarisë',web_locks:'Përditësoje',route:'Log Check',
  })) {
    const w=fixture([{deferred:true,reason}]);await w.flow.retry();
    assert.ok(w.last().text.includes(phrase),reason);
    assert.equal(w.last().reason,reason);
    assert.equal(w.timers.size,0);
    w.flow.stop();
  }
  for(const result of [{},{status:'applied'},{error:'private db detail'}]) {
    const w=fixture([result]);await w.flow.retry();
    assert.match(w.last().text,/Nuk u verifikua/);
    assert.equal(w.last().done,undefined);assert.equal(w.timers.size,0);
    w.flow.stop();
  }
  const absent=fixture([],null);await absent.flow.retry();
  assert.equal(absent.calls.length,0);assert.match(absent.last().text,/Kopja e logbook-ut/);
  absent.flow.stop();
  const blocked=fixture([],()=>{throw Error('storage blocked');});await blocked.flow.retry();
  assert.equal(blocked.calls.length,0);assert.match(blocked.last().text,/Kopja e logbook-ut/);
  blocked.flow.stop();
});

test('one in-flight attempt survives repeated clicks and cleanup cancels late replies',async()=>{
  let resolve;
  const w=fixture([()=>new Promise(done=>{resolve=done;})]);
  const first=w.flow.retry();
  await Promise.resolve();await w.flow.retry();
  assert.equal(w.calls.length,1);
  assert.equal(await w.tick(),15000);
  assert.equal(w.last().open,true);
  const count=w.statuses.length;
  w.flow.stop();
  resolve({status:'applied',jobId:'test'});
  await first;
  assert.equal(w.statuses.length,count);
  assert.equal(w.host.__rrAccountState,undefined);
  assert.equal(w.timers.size,0);
});

test('applied receipt opens log review, while event-driven retry resumes only upon reconnection',async()=>{
  const w=fixture([{deferred:true,reason:'offline'},{status:'applied',jobId:'test'}]);
  await w.flow.retry();
  assert.equal(w.timers.size,0);
  w.host.dispatchEvent(new Event('online'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(w.last().done);
  assert.match(w.last().text,/Korrigjimet u ruajtën/);
  assert.equal(await w.tick(),1500);
  assert.deepEqual(w.paths,['/#review-log-gaps']);
  w.flow.stop();
});

test('bounded batches require manual continuation and installed original restore uses its standard gate',async()=>{
  const w=fixture(Array.from({length:9},(_,i)=>({status:'applied',jobId:'test-'+i,more:i<8})));
  await w.flow.retry();
  for(let i=0;i<7;i++) await w.tick();
  assert.equal(w.timers.size,0);assert.match(w.last().text,/Ka edhe kërkesa/);
  await w.flow.retry();assert.equal(w.last().done,true);
  w.flow.stop();
  const generated=readFileSync('source/src/modules/cloud/AuthorizedLogbookRecoveryPage.jsx','utf8');
  assert.match(generated,/<AuthGate key="confirmed" DeviceGate=\{RecoveryDeviceGate\}><ConfirmedCorrections\/>/);
  assert.match(generated,/<AuthGate key="original"><Recovery\/>/);
  assert.match(generated,/checkAuthorizedLogbookRecovery\(\{restoreHere:true\}\)/);
  assert.match(generated,/<main lang="sq"/);
  assert.match(generated,/Provo përsëri/);
  const source=readFileSync(new URL('confirmedPage.js',import.meta.url),'utf8');
  assert.ok(generated.includes(source.replace('export function confirmedRecoveryFlow','function confirmedRecoveryFlow')));
});
