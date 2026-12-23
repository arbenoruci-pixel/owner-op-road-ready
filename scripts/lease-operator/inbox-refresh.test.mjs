import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {createInboxQueue,retryInboxRead} from '../../app/operator/inboxRead.js';
import {readCompanyToday,readBolRateAlerts} from '../../app/operator/companyToday.js';
import {partitionMailHolds,attentionDecisions} from '../../app/operator/inboxAttention.js';

const arrival={event:'delivery_arrival',operatorId:'a',loadId:'one',jobId:'old',createdAt:'2026-12-20T03:00Z'};
const report={rows:[{operatorId:'a',id:'one',priorArrivalJob:'old'}]};
const context=(status='delivered',completed=true)=>({today:{drivers:[{
  operatorId:'a',loads:[{id:'one',operator_id:'a',status,pod_received_at:'2026-12-20T07:00Z'}],
  tripStates:{one:{completed}},
}]}});

test('cold start and failed review do not promote a past arrival or claim it was handled',()=>{
  for(const source of [{today:null},context(),context('closed')]){
    const {history,active,unverified}=partitionMailHolds([arrival],null,source);
    assert.deepEqual(unverified,[arrival]);
    assert.deepEqual(history,[]);
    assert.deepEqual(attentionDecisions([],[],null,null,active),[]);
  }
  assert.deepEqual(partitionMailHolds([arrival],report,context()).history,[arrival]);
  const current={rows:[{operatorId:'a',id:'one',priorArrivalJob:null}]};
  assert.deepEqual(partitionMailHolds([arrival],current,context()).active,[arrival]);
});
test('a real hold survives an outage, a reopened stop, or a change of job',()=>{
  const recent={...arrival,jobId:'new',createdAt:'2026-12-20T09:00Z'};
  const others=['pod','pickup_documents','pickup_arrival'].map(event=>({...arrival,event}));
  const alerts=partitionMailHolds([arrival,recent,...others],null,context());
  assert.deepEqual(alerts.active,[recent,...others]);
  assert.deepEqual(alerts.unverified,[arrival]);
  for(const snapshot of [context('picked_up',false),context('assigned',false),context('delivered',false)]){
    for(const r of [report,null])assert.deepEqual(partitionMailHolds([arrival],r,snapshot).active,[arrival]);
  }
  assert.deepEqual(partitionMailHolds([recent],report,context()).active,[recent]);
  const unrelated={...arrival,operatorId:'b'};
  assert.deepEqual(partitionMailHolds([unrelated],report,context()).history,[]);
});

test('one queue caps simultaneous reads, serializes aggregates and releases slots after errors',async()=>{
  const queue=createInboxQueue();
  let total=0,heavy=0,peak=0,maxHeavy=0;
  const jobs=Array.from({length:28},(_,i)=>{
    const aggregate=i%3===0;
    return queue(async()=>{
      peak=Math.max(peak,++total);
      if(aggregate)maxHeavy=Math.max(maxHeavy,++heavy);
      await sleep(2);
      if(aggregate)heavy--;
      total--;
      if(i===3)throw Error('simulation');
      return i;
    },undefined,aggregate);
  });
  const results=await Promise.allSettled(jobs);
  assert.equal(results.filter(r=>r.status==='rejected').length,1);
  assert.equal(results.at(-1).value,27);
  assert.equal(peak,3);
  assert.equal(maxHeavy,1);
});

test('a superseded refresh cannot start stale queued tasks',async()=>{
  const queue=createInboxQueue();
  const controller=new AbortController();
  const gate=Promise.withResolvers();
  const busy=queue(()=>gate.promise,undefined,true);
  let calls=0;
  const obsolete=queue(()=>calls++,controller.signal,true);
  controller.abort();
  await assert.rejects(obsolete,{name:'AbortError'});
  gate.resolve();
  await busy;
  assert.equal(await queue(()=>123,undefined,true),123);
  assert.equal(calls,0);
});

test('statement timeout defers the scan to the next poll, which can recover',async()=>{
  let count=0;
  const api={rpc(){return ++count===1?{error:{code:'57014'},status:500}:{data:[]};}};
  await assert.rejects(readBolRateAlerts(api,'owner','owner'));
  assert.equal(count,1);
  assert.deepEqual(await readBolRateAlerts(api,'owner','owner'),{ownerId:'owner',rows:[]});
  let attempts=0;
  await assert.rejects(retryInboxRead(()=>{attempts++;return new Promise(()=>{});},
    {deferTimeout:true,timeoutMs:5}),{code:'OPERATOR_READ_TIMEOUT'});
  assert.equal(attempts,1);
});

test('Today keeps its 12-load coverage but only two routes run at once; a timeout stays isolated',async()=>{
  const rows=Array.from({length:12},(_,i)=>({id:'r'+i,operator_id:'a',load_type:'FREIGHT',status:'assigned'}));
  const seen=[];
  let peak=0,reading=0;
  const api={
    from(table){
      let data=[];
      return {select(){return this;},eq(){return this;},order(){return this;},
        in(field,ids){if(table==='rr_lease_loads'&&field==='status'&&ids.includes('assigned'))data=rows;return this;},
        limit(){return {data};}};
    },
    async rpc(name,args){
      if(name!=='rr_lease_driver_route')return {data:[]};
      seen.push(args.p_load_id);
      peak=Math.max(peak,++reading);
      await sleep(3);
      reading--;
      return args.p_load_id==='r2'?{error:{code:'57014'},status:500}:{data:[{kind:'pickup',key:'p'}]};
    },
  };
  const result=await readCompanyToday(api,[{id:'a'}]);
  assert.equal(peak,2);
  assert.equal(seen.length,12);
  assert.equal(new Set(seen).size,12);
  assert.equal(Object.keys(result.routes).length,11);
  assert.ok(result.warnings.includes('Some stops could not be checked.'));
});
