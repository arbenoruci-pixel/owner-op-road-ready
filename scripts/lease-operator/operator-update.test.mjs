import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { watchOperatorBuild, trackPodUpload, guardOperatorQueue, trackOperatorWrite } from '../../app/operator/operatorUpdate.js';

function events() {
  const handlers = new Map();
  return {
    addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type,new Set()); handlers.get(type).add(fn); },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    emit(type, target) { for (const handler of handlers.get(type) || []) handler({type, target}); },
  };
}

function fixture({ url = '/operator?podInvoice=load#tools', initialUrl = url, storage = new Map(), build = 'build-a', worker, Channel } = {}) {
  const state = {remote:build, requests:0, reloads:[], notices:[], busy:false, fields:[], controls:[]};
  const toUrl = path => new URL(path, 'https://example.test').href;
  const doc = {
    ...events(), body:{}, visibilityState:'visible',
    querySelector:selector => (selector.includes('passive-view') ? state.passive : state.busy) ? {} : null,
    querySelectorAll:() => state.fields,
  };
  const win = {
    ...events(), navigator:{onLine:true,serviceWorker:worker},BroadcastChannel:Channel,
    location:{href:toUrl(url), reload:() => state.reloads.push(win.location.href)},
    performance:{getEntriesByType:() => [{name:toUrl(initialUrl)}]},
    sessionStorage:{getItem:k => storage.get(k), setItem:(k,v) => storage.set(k,v)},
    setTimeout, clearTimeout,
    setInterval(fn,ms){state.interval=ms;state.poll=fn; return 1;}, clearInterval(){state.poll=null;},
    MutationObserver:class { constructor(fn){state.mutate=fn;} observe() {} disconnect() {} },
    fetch:async (url, opts) => {
      assert.match(url,/^\/app-version\.json\?operator=/);assert.equal(opts.cache,'no-store');assert.equal(opts.credentials,'omit');
      state.requests++;
      if(state.fail) throw Error('offline');
      return {ok:true,json:async()=>({build:state.remote})};
    },
  };
  const watcher = watchOperatorBuild(win, doc, build, status => state.notices.push(status));
  return {state,doc,win,watcher};
}

function field(tag='INPUT') {
  return {
    matches:() => tag !== 'BUTTON', closest(selector) { return selector === 'button' && tag === 'BUTTON' ? this : null; },
    isConnected:true, tagName:tag, type:tag === 'INPUT' ? 'text' : 'button', value:'', defaultValue:'',
  };
}

test('checks cold launch, resume, online; applies a differing exact build to the same window and URL once',async()=>{
  const storage = new Map(), f = fixture({storage});await tick();
  assert.equal(f.state.requests,1);assert.deepEqual(f.state.reloads,[]);
  f.doc.visibilityState='hidden';f.state.remote='build-b';f.doc.emit('visibilitychange');await tick();
  assert.equal(f.state.requests,1);
  f.doc.visibilityState='visible';f.win.emit('pageshow');f.doc.emit('visibilitychange');f.win.emit('online');await tick();
  assert.equal(f.state.requests,2);assert.deepEqual(f.state.reloads,[f.win.location.href]);f.watcher.stop();
  const again=fixture({storage});again.state.remote='build-b';await tick();
  assert.deepEqual(again.state.reloads,[]);assert.equal(again.state.notices.at(-1),null);again.watcher.stop();
  const rollback=fixture({storage:new Map(),build:'build-b'});rollback.state.remote='build-a';await tick();
  assert.equal(rollback.state.reloads.length,1);rollback.watcher.stop();
});

test('foreground polling applies an update after editing, scanning and upload have all ended', async()=>{
  const f=fixture(); await tick();
  f.doc.emit('click',field('BUTTON'));
  f.state.fields=[{type:'file',files:[{}]}]; f.state.remote='build-b'; await f.state.poll();
  assert.equal(f.state.notices.at(-1),'busy'); assert.equal(f.state.reloads.length,0);
  f.state.busy=true; f.state.fields=[]; f.state.mutate(); assert.equal(f.state.reloads.length,0);
  let finish; const upload=trackPodUpload(new Promise(resolve=>{ finish=resolve; }));
  f.state.busy=false; f.state.mutate(); assert.equal(f.state.reloads.length,0);
  finish(); await upload; f.win.emit('rr-pod-upload-settled');
  assert.deepEqual(f.state.reloads,[f.win.location.href]); f.watcher.stop(); assert.equal(f.state.poll,null);
});

test('retains controlled edits and automatically applies after the form unmounts',async()=>{
  const f=fixture(); await tick();
  const input=field(); f.doc.emit('focusin',input); input.value='draft'; f.doc.emit('input',input); input.defaultValue=input.value;
  f.state.remote='build-b'; f.win.emit('online'); await tick(); assert.equal(f.state.notices.at(-1),'busy');
  assert.equal(f.state.reloads.length,0);
  input.isConnected=false; f.state.mutate(); assert.equal(f.state.reloads.length,1); f.watcher.stop();
});

test('preserves email confirmation and callbacks even after the auth SDK consumes their parameters',async()=>{
  for (const initialUrl of ['/operator/confirm','/operator?code=example','/operator#access_token=example']) {
    const f=fixture({initialUrl});f.state.remote='build-b';f.win.emit('pageshow');await tick();
    assert.equal(f.state.requests,0);assert.equal(f.state.reloads.length,0);f.watcher.stop();
  }
  const f=fixture();await tick();f.win.navigator.onLine=false;f.state.remote='build-b';
  f.win.emit('online');await tick();assert.equal(f.state.requests,1);assert.equal(f.state.reloads.length,0);
  f.watcher.stop();f.win.navigator.onLine=true;f.win.emit('online');await tick();assert.equal(f.state.requests,1);
});

test('automatically refreshes a clean Load or Pay screen after passive navigation and a real background round trip',async()=>{
  const f=fixture();await tick();
  const tab=field('BUTTON');
  tab.closest=selector=>selector.includes('operator-navigation') || selector==='button' ? tab : null;
  f.state.passive=true;f.doc.emit('click',tab);
  f.state.remote='build-b';
  f.win.emit('pageshow');await tick();assert.equal(f.state.reloads.length,1);
  f.doc.visibilityState='hidden';f.doc.emit('visibilitychange');f.doc.visibilityState='visible';f.doc.emit('visibilitychange');await tick();
  assert.equal(f.state.reloads.length,1);f.watcher.stop();
});

test('opening a form, then returning from the background never interrupts the draft or an email code request',async()=>{
  const f=fixture();await tick();f.state.passive=true;
  f.doc.emit('click',field('BUTTON'));f.state.busy=true;
  f.doc.visibilityState='hidden';f.doc.emit('visibilitychange');f.state.remote='build-b';
  f.doc.visibilityState='visible';f.doc.emit('visibilitychange');await tick();
  assert.deepEqual(f.state.reloads,[]);assert.equal(f.state.notices.at(-1),'busy');f.watcher.stop();
});

test('background poll updates only the current operator URL, including an idle hidden tab',async()=>{
  const f=fixture();await tick();
  assert.equal(f.state.interval,60000);
  f.doc.visibilityState='hidden';f.doc.emit('visibilitychange');
  await f.state.poll();assert.equal(f.state.reloads.length,0);
  f.state.remote='build-b';await f.state.poll();
  assert.deepEqual(f.state.reloads,[f.win.location.href]);f.watcher.stop();
});

test('a frozen or offline app verifies the deployment on wake and reloads once',async()=>{
  const f=fixture();await tick();
  f.doc.visibilityState='hidden';f.doc.emit('visibilitychange');f.doc.emit('freeze');
  f.state.remote='build-b';await f.state.poll();
  assert.equal(f.state.requests,1);
  f.win.navigator.onLine=false;f.doc.emit('resume');await tick();
  assert.equal(f.state.reloads.length,0);
  f.win.navigator.onLine=true;f.win.emit('online');await tick();
  assert.equal(f.state.reloads.length,1);
  f.doc.visibilityState='visible';f.doc.emit('visibilitychange');f.win.emit('focus');await tick();
  assert.equal(f.state.reloads.length,1);f.watcher.stop();
});

test('resume ignores a superseded hidden response and rechecks the live release',async()=>{
  const f=fixture();await tick();
  f.doc.visibilityState='hidden';f.doc.emit('visibilitychange');
  let finish;const real=f.win.fetch;
  f.win.fetch=()=>new Promise(resolve=>{finish=resolve;});
  const hidden=f.state.poll();f.win.fetch=real;
  f.doc.visibilityState='visible';f.doc.emit('visibilitychange');await tick();
  finish({ok:true,json:async()=>({build:'stale-b'})});await hidden;
  assert.equal(f.state.reloads.length,0);
  f.state.remote='real-c';f.win.emit('focus');await tick();
  assert.equal(f.state.reloads.length,1);f.watcher.stop();
});

test('hidden queues wait for local writes and server acknowledgement without waiting on stored reviews',async()=>{
  let state={ready:false,busy:false,entries:[]},notify,finish;
  const release=guardOperatorQueue({snapshot:()=>state,subscribe(fn){notify=fn;return()=>{notify=null;};}});
  const f=fixture();await tick();
  try{
    f.doc.visibilityState='hidden';f.state.remote='b';await f.state.poll();
    assert.equal(f.state.notices.at(-1),'busy');
    const write=trackOperatorWrite(new Promise(resolve=>{finish=resolve;}));
    state={...state,ready:true};notify();f.state.mutate();assert.equal(f.state.reloads.length,0);
    state.entries=[{state:'pending'}];notify();finish();await write;
    f.state.mutate();assert.equal(f.state.reloads.length,0);
    state={...state,busy:true,entries:[{state:'sending'}]};notify();
    f.state.mutate();assert.equal(f.state.reloads.length,0);
    state={...state,busy:false,entries:[{state:'confirmed'},{state:'review'}]};notify();
    f.win.emit('rr-pod-upload-settled');assert.equal(f.state.reloads.length,1);
  }finally{release();f.watcher.stop();}
});

test('background dispatch, update hints and worker events must verify the build before reload',async()=>{
  const worker=events();let channel;
  class Channel{constructor(){channel=this;}postMessage(next){this.sent=next;}close(){this.closed=true;}}
  const f=fixture({worker,Channel});await tick();f.doc.visibilityState='hidden';
  channel.onmessage({data:'untrusted-change'});await tick();
  assert.equal(f.state.reloads.length,0);
  f.state.remote='b';f.state.fail=true;worker.emit('controllerchange');await tick();
  assert.equal(f.state.reloads.length,0);
  f.state.fail=false;worker.emit('controllerchange');await tick();
  assert.equal(channel.sent,'b');assert.equal(f.state.reloads.length,1);
  f.watcher.stop();assert.equal(channel.closed,true);
});

test('shell preparation is scoped to the MyLoad worker and work is checked again afterwards',async()=>{
  let posted=0;const worker={...events(),controller:{
    scriptURL:'https://example.test/operator-load-alerts-sw.js?v=offline1',
    postMessage(message,[port]){
      posted++;assert.deepEqual(message,{type:'RR_OPERATOR_PREPARE_OFFLINE',build:'new-build',assets:[]});
      f.state.busy=true;port.postMessage({ok:true,ready:true,build:'new-build'});port.close();
    },
  }};
  const f=fixture({worker});await tick();
  f.doc.visibilityState='hidden';f.state.remote='new-build';await f.state.poll();
  assert.equal(posted,1);assert.equal(f.state.reloads.length,0);
  f.state.busy=false;f.state.mutate();assert.equal(f.state.reloads.length,1);
  f.watcher.stop();
});

test('never reload the main app, a parked page, or a dirty hidden form',async()=>{
  const other=fixture({url:'/'});await tick();other.state.remote='other';await other.state.poll();
  assert.equal(other.state.requests,0);other.watcher.stop();
  const f=fixture();await tick();
  const input=field();f.doc.emit('focusin',input);input.value='original';f.doc.emit('input',input);
  f.doc.visibilityState='hidden';f.state.remote='b';await f.state.poll();
  assert.equal(f.state.reloads.length,0);
  f.win.emit('pagehide');input.isConnected=false;f.state.mutate();assert.equal(f.state.reloads.length,0);
  f.doc.visibilityState='visible';f.win.emit('pageshow');await tick();assert.equal(f.state.reloads.length,1);f.watcher.stop();
});

test('a persisted review chain allows a release while runnable steps still block it',async()=>{
  let notify;
  const entries=[{requestId:'email',state:'review'},{requestId:'finish',state:'pending',dependencies:['email']},
    {requestId:'arrival',state:'pending',dependencies:['finish']},{requestId:'other',state:'pending'}];
  const release=guardOperatorQueue({snapshot:()=>({ready:true,busy:false,entries}),subscribe(fn){notify=fn;return()=>{};}});
  const f=fixture();await tick();
  try{
    f.state.remote='build-b';await f.state.poll();await tick();
    assert.equal(f.state.notices.at(-1),'busy');assert.equal(f.state.reloads.length,0);
    entries.at(-1).state='confirmed';notify();f.state.mutate();await tick();
    assert.equal(f.state.reloads.length,1);
    assert.deepEqual(entries.map(e=>e.state),['review','pending','pending','confirmed']);
  }finally{release();f.watcher.stop();}
});
