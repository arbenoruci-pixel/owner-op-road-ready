import test from 'node:test';
import assert from 'node:assert/strict';
import {arrivalQueue} from '../../app/operator/pendingStopArrivals.js';

const at = '2026-12-02T16:00:00.000Z';
function fixture() {
  const records=new Map(), calls=[];
  const storage={
    get length(){return records.size;},key:i=>Array.from(records.keys())[i],
    getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k),
  };
  const f={online:false, actor:'u1', route:[{key:'p',arrivalTimeEnabled:true}], response:null, clock:at};
  const client={
    auth:{getSession:async()=>({data:{session:{user:{id:f.actor}}}})},
    rpc:async(name,args)=>{
      calls.push({name,args});
      if(name==='rr_lease_driver_route')return {data:f.route};
      if(f.response instanceof Error)throw f.response;
      return f.response || {data:{arrivedAt:args.p_reported_at,officeNotice:'queued'}};
    },
  };
  return Object.assign(f,{calls,storage,queue:(userId='u1',operatorId='o1')=>arrivalQueue({userId,operatorId,client,storage:()=>storage,online:()=>f.online,now:()=>new Date(f.clock)})});
}

test('a tap survives a reload, duplicate taps, and offline days; sync preserves the first timestamp and route key', async()=>{
  const f=fixture(); const a=f.queue(); a.start();
  const first=a.capture('load','p'); f.clock='2026-12-05T15:00:00.000Z';
  assert.equal(a.capture('load','p').reportedAt,first.reportedAt);
  assert.equal(f.storage.length,1); assert.deepEqual(f.calls,[]); a.stop();
  f.online=true; const reopened=f.queue(); reopened.start(); await reopened.retry();
  assert.equal(f.calls.length,2); assert.equal(f.calls[0].name,'rr_lease_driver_route');
  assert.deepEqual(f.calls[1].args,{p_load_id:'load',p_stop_key:'p',p_reported_at:at});
  assert.equal(reopened.snapshot()[reopened.lookup('load','p')].state,'confirmed');
  assert.equal(f.storage.length,0);
});

test('an ambiguous response is reconciled without a second arrival or external notice',async()=>{
  const f=fixture(); f.online=true;f.response=Error('network lost after commit');
  const a=f.queue();a.start();a.capture('load','p');await a.retry();
  assert.equal(a.snapshot()[a.lookup('load','p')].state,'checking');
  f.route=[{key:'p',arrivalTimeEnabled:true,arrivedAt:at,officeNotice:'submitted'}];
  await a.retry();
  assert.equal(f.calls.filter(c=>c.name.endsWith('_arrive_at')).length,1);
  assert.equal(a.snapshot()[a.lookup('load','p')].officeNotice,'submitted');
});

test('other signed-in workspaces cannot sync or view a prior tap',async()=>{
  const f=fixture();const first=f.queue();first.start();first.capture('L','p'); first.stop();
  f.actor='u2';f.online=true;
  const other=f.queue('u2'),otherOperator=f.queue('u1','o2');other.start();otherOperator.start();
  await Promise.all([other.retry(),otherOperator.retry()]);
  assert.deepEqual(other.snapshot(),{}); assert.deepEqual(otherOperator.snapshot(),{}); assert.deepEqual(f.calls,[]);
  const old=f.queue();old.start();await old.retry();assert.deepEqual(f.calls,[]);
});

test('edited and completed stops retain a local review receipt, until the driver clears it',async()=>{
  for (const route of [[],[{key:'p',doneAt:at}],[{key:'p',arrivalNeedsReview:true}]]) {
    const f=fixture();const a=f.queue();a.start();a.capture('L','p');a.stop();f.online=true;f.route=route;
    const next=f.queue();next.start();await next.retry();await next.retry();
    assert.equal(f.calls.filter(c=>c.name.endsWith('_arrive_at')).length,0);
    assert.equal(next.snapshot()[next.lookup('L','p')].state,'review');assert.equal(f.storage.length,1);
    next.dismiss(next.lookup('L','p'));assert.equal(f.storage.length,0);
  }
});

test('storage failures remain visibly in memory, and an invalid clock is sent for dispatch review',async()=>{
  const f=fixture();f.storage.setItem=()=>{throw Error('full')};const q=f.queue();q.start();
  const entry=q.capture('L','p');assert.equal(entry.durable,false);assert.equal(f.storage.length,0);
  f.online=true;f.response={error:{code:'22023'}};await q.retry();
  assert.equal(q.snapshot()[q.lookup('L','p')].state,'review');assert.equal(f.calls.length,2);
  await q.retry();assert.equal(f.calls.length,2);
});

test('offline broker delivery follows the client that captured the first tap across updates',async()=>{
  for (const autoBrokerArrival of [false,true]) {
    const f=fixture(); const first=f.queue(); first.start();
    first.capture('load','p',autoBrokerArrival);
    first.capture('load','p',!autoBrokerArrival);
    if (!autoBrokerArrival) {
      const key=first.lookup('load','p'), old=JSON.parse(f.storage.getItem(key));
      delete old.autoBrokerArrival;
      f.storage.setItem(key,JSON.stringify(old));
    }
    first.stop();
    f.online=true;
    f.route=[{key:'p',arrivalTimeEnabled:true,autoBrokerArrivalEnabled:true}];
    const refreshed=f.queue(); refreshed.start(); await refreshed.retry();
    assert.equal(f.calls[1].name,autoBrokerArrival ? 'rr_driver_stop_arrive_notify' : 'rr_lease_driver_stop_arrive_at');
    assert.equal(f.calls[1].args.p_reported_at,at);
  }
});

test('a reconnect restores facility status without keeping addresses locally or replaying a queued email',async()=>{
  const f=fixture();f.online=true;f.response=Error('connection lost after commit');
  const queue=f.queue();queue.start();queue.capture('L','p',true);await queue.retry();
  f.route=[{key:'p',arrivedAt:at,officeNotice:'submitted',brokerArrivalNotice:'queued',
    facilityArrivalNotice:'submitted',arrivalNotifyEmail:'dock@example.test'}];
  await queue.retry();await queue.retry();
  const entry=queue.snapshot()[queue.lookup('L','p')];
  assert.equal(entry.facilityArrivalNotice,'submitted');
  assert.equal(entry.arrivalNotifyEmail,undefined);
  assert.equal(f.storage.length,0);
  assert.equal(f.calls.filter(c=>c.name==='rr_driver_stop_arrive_notify').length,1);
});
