import test from 'node:test';
import assert from 'node:assert/strict';
import {workflowArrivalQueue} from '../../app/operator/operatorWorkflowArrivals.js';

function memoryStorage(){const values=new Map();return {get length(){return values.size;},key:index=>[...values.keys()][index],getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};}
function fixture(run){
  const scope={userId:'driver',operatorId:'operator'},listeners=new Set(),entries=[],calls=[];
  const workflow={scope,snapshot:()=>({entries}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},retry:async options=>{assert.equal(options.force,true);},
    async arrive(loadId,stopKey,options){
      calls.push({loadId,stopKey,...options});await run?.(calls.length);
      const occurredAt=options.occurredAt||'2026-12-11T18:00:00Z';
      entries.push({kind:'workflow',action:'arrive',loadId,stopKey,occurredAt,payload:{notifyBroker:options.notifyBroker},state:'pending'});
      for(const fn of listeners)fn();return {key:stopKey,arrivedAt:occurredAt,localOnly:true};
    }};
  const storage=memoryStorage(),facade=workflowArrivalQueue(workflow,{storage:()=>storage});
  const legacy={...scope,loadId:'load',stopKey:'pickup',reportedAt:'2026-12-10T12:34:56.789Z',autoBrokerArrival:true,state:'local'};
  return {facade,workflow,storage,legacy,calls,key:facade.lookup('load','pickup'),entries};
}

test('arrival controls use the local durable time and expose only acknowledged notification receipts',async()=>{
  const {facade,entries,key}=fixture();facade.start();
  try{
    const result=await facade.capture('load','pickup',true,{key:'pickup'});
    assert.equal(result.localOnly,true);assert.equal(facade.snapshot()[key].state,'local');
    assert.equal(facade.snapshot()[key].officeNotice,undefined);
    entries[0].state='confirmed';entries[0].result={arrivedAt:'2026-12-11T18:00:00Z',officeNotice:'queued'};
    facade.stop();facade.start();
    assert.equal(facade.snapshot()[key].state,'confirmed');assert.equal(facade.snapshot()[key].officeNotice,'queued');
  }finally{facade.stop();}
});

test('legacy migration coalesces concurrent retries and preserves a changed legacy record during the durable write',async()=>{
  let release;const blocked=new Promise(resolve=>{release=resolve;});
  const {facade,storage,legacy,key,calls}=fixture(()=>blocked);
  storage.setItem(key,JSON.stringify(legacy));facade.start();
  const retry=facade.retry();assert.equal(calls.length,1);
  const changed=JSON.stringify({...legacy,state:'checking'});storage.setItem(key,changed);
  release();await retry;
  assert.equal(calls.length,1);assert.equal(calls[0].occurredAt,legacy.reportedAt);assert.equal(calls[0].notifyBroker,true);
  assert.equal(storage.getItem(key),changed);facade.stop();
});

test('a failed initial migration retains the old time and retries automatically when the local grant becomes ready',async()=>{
  let ready=false;
  const {facade,storage,legacy,key,calls}=fixture(()=>{if(!ready)throw Error('Local grant still opening');});
  storage.setItem(key,JSON.stringify(legacy));facade.start();await facade.retry();
  assert.ok(storage.getItem(key));assert.equal(calls.length,1);
  ready=true;await facade.retry();assert.equal(calls.length,2);
  assert.equal(calls[1].occurredAt,legacy.reportedAt);assert.equal(storage.getItem(key),null);facade.stop();
});
