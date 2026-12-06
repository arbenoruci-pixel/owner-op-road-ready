import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const moduleUrl = name => pathToFileURL(resolve('source/src/modules/logbook', name)).href;
const {dayDurationMinutes, logSignState, signingWarnings, signBlockMessage, signConfirmMessage} = await import(moduleUrl('signing.js'));
const {materializeCarriedDayForCertificationV11026} = await import(moduleUrl('continuityV11026.js'));
const {displayEventsForDayFromState} = await import(moduleUrl('../../core/timeline/displayTimeline.js'));
const {createUnsignedReviewClient, prepareUnsignedSignature, unsignedReviewEnvironment} = await import(moduleUrl('unsignedReviewClient.js'));
const workerUrl = moduleUrl('unsignedReview.worker.js');
const zone = 'America/Los_Angeles';
const day = '2025-09-05', older = '2025-09-04', gap = '2025-09-06';
const off = {id:'synthetic', startMin:0, endMin:1440, status:'OFF', city:'Example', state:'IL', source:'manual'};
const book = {activeDay:day, homeTerminalTimeZone:'America/New_York', eventsByDay:{
  [older]:[off], [day]:[{...off,id:'second'}],
  [gap]:[{...off,id:'incomplete',startMin:390,endMin:810}],
}, signatureByDay:{}, driver:{truck:'1'}, driverProfile:{name:'Synthetic'}, currentStatus:'OFF'};

function atPhoneTime(iso, fn) {
  const actualDate = Date;
  const originalWindow = globalThis.window;
  const time = actualDate.parse(iso);
  const zoneStorage = {getItem:() => zone};
  globalThis.Date = class extends actualDate {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  };
  globalThis.window = {localStorage:zoneStorage};
  try { return fn(); }
  finally { globalThis.Date = actualDate; globalThis.window = originalWindow; }
}

function browserWorker() {
  const source = `
    import {parentPort} from 'node:worker_threads';
    globalThis.self = globalThis;
    self.postMessage = msg => parentPort.postMessage(msg);
    await import(${JSON.stringify(workerUrl)});
    parentPort.on('message', data => self.onmessage({data}));
  `;
  return new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)));
}

test('worker matches the existing row, fatal and confirmation checks with original zone and tap time', async() => {
  const thread = browserWorker();
  let id = 0;
  async function run(snapshot, iso, task) {
    const next = ++id;
    const result = new Promise((ok, bad) => {
      const remove = () => {thread.off('message', receive); thread.off('error', fail);};
      const fail = e => {remove();bad(e);};
      const receive = data => {remove();try {assert.equal(data.id,next); assert.ok(!data.error,data.error);ok(data.value);} catch(e) {bad(e);}};
      thread.once('message',receive);thread.once('error',fail);
    });
    thread.postMessage({...task,id:next,observedAt:Date.parse(iso),timeZone:zone,state:snapshot});
    return result;
  }
  try {
    for (const iso of ['2026-03-08T09:59:00Z','2026-03-08T10:01:00Z','2026-11-01T08:59:00Z',
      '2026-11-01T09:01:00Z','2026-11-01T04:15:00Z']) {
      const candidate = iso.startsWith('2026-03') ? '2026-03-08' : '2026-11-01';
      const events = {[candidate]:[off]};
      const state = {...book,eventsByDay:events};
      const row = await run(state,iso,{kind:'row',day:candidate});
      const expected = atPhoneTime(iso,() => ({
        durationMinutes:dayDurationMinutes(displayEventsForDayFromState(events,candidate,{nowMinute:1440})),
        label:logSignState(state,candidate).label, count:signingWarnings(state,candidate).length,
      }));
      assert.deepEqual(row,expected,iso);
    }
    const iso = '2026-10-15T13:15:00Z';
    for (const selected of [[day],[gap],[older,day],[day,gap]]) {
      const batch = selected.length > 1;
      const actual = await run(book,iso,{kind:'signature',days:selected,batch});
      const expected = atPhoneTime(iso,()=>{
        const state = selected.reduce((s,d)=>materializeCarriedDayForCertificationV11026(s,d),book);
        const blocks=selected.map(d=>[d,signBlockMessage(state,d)]).filter(([,message])=>message);
        const warnings=blocks.length?[]:selected.map(d=>[d,signConfirmMessage(state,d)]).filter(([,message])=>message);
        return {
          blockMessage:batch?blocks.map(([d,w])=>d+':\n'+w).join('\n\n'):blocks[0]?.[1]||'',
          confirmMessage:batch&&warnings.length?'Review before signing listed logs:\n\n'+warnings.map(([d,w])=>d+': '+w.replace('Review before signing this log:','').trim()).join('\n\n'):warnings[0]?.[1]||'',
        };
      });
      assert.deepEqual(actual,expected);
    }
    assert.deepEqual(book.signatureByDay,{});
    assert.equal(book.eventsByDay[gap][0].startMin,390);
  } finally {await thread.terminate();}
});

test('signatures and advisories have isolated workers; stale replies and failure never pass a review', async()=>{
  const originalWorker = globalThis.Worker, instances=[];
  globalThis.Worker = class {
    messages=[];
    constructor(){instances.push(this);}
    postMessage(message){this.messages.push(message);}
    terminate(){this.closed=true;}
    reply(value){this.onmessage({data:{id:this.messages.at(-1).id,value}});}
  };
  const client = createUnsignedReviewClient();
  try {
    const data = {...book,dotWallet:{largeOriginal:'x'.repeat(1000)}};
    const first = client.reviewDay(data,older);
    const background = instances[0];
    assert.equal(background.messages[0].state.dotWallet,undefined);
    background.reply({durationMinutes:1440,label:'Needs signature',count:2});assert.equal((await first).count,2);
    const second = client.reviewDay(data,day);assert.equal('state' in background.messages[1],false);
    const action = prepareUnsignedSignature(data,[day],{batch:false});
    const selected = instances[1];
    client.cancelReview();await assert.rejects(second,{name:'AbortError'});
    assert.equal(background.closed,true);assert.ok(!selected.closed);
    background.reply({count:999});selected.reply({blockMessage:'',confirmMessage:'Exact selected-day notice'});
    assert.equal((await action).confirmMessage,'Exact selected-day notice');assert.equal(selected.closed,true);
    const failure = prepareUnsignedSignature(data,[day],{batch:false});
    instances[2].onerror();await assert.rejects(failure,/could not run/);
    const malformed = prepareUnsignedSignature(data,[day],{batch:false});
    instances[3].reply({label:'missing verification'});await assert.rejects(malformed,/Could not verify/);
    const aborted = new AbortController();
    const abandoned=prepareUnsignedSignature(data,[day],{signal:aborted.signal});aborted.abort();
    await assert.rejects(abandoned,{name:'AbortError'});assert.equal(instances[4].closed,true);
  } finally {client.dispose();globalThis.Worker=originalWorker;}
});

test('long historical reviews retain their context within the day, and invalidate on either terminal midnight',()=>{
  const key=iso=>atPhoneTime(iso,()=>unsignedReviewEnvironment(book));
  assert.equal(key('2026-11-01T08:59:00Z'),key('2026-11-01T09:01:00Z'));
  assert.notEqual(key('2026-11-01T03:59:00Z'),key('2026-11-01T04:01:00Z'));
  assert.notEqual(key('2026-11-01T06:59:00Z'),key('2026-11-01T07:01:00Z'));
});
