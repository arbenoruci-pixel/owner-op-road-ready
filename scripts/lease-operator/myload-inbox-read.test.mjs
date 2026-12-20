import test from 'node:test';
import assert from 'node:assert/strict';
import {retryInboxRead} from '../../app/operator/inboxRead.js';
import {readCompanyToday} from '../../app/operator/companyToday.js';
import {companyPayOverview,newestPaidDriver,draftWithDeliveries} from '../../app/operator/companyPayOverview.js';

test('a late backfill cannot replace a newer paid week on either card',()=>{
  const now=Date.parse('2026-12-19T19:00Z');
  const receipts=[
    {operator_id:'a',week_start:'2026-11-30',paid_at:'2026-12-13T19:10Z',payment_amount_cents:670328},
    {operator_id:'a',week_start:'2026-12-07',paid_at:'2026-12-13T18:10Z',payment_amount_cents:597463},
    {operator_id:'b',week_start:'2026-11-30',paid_at:'2026-12-15T20:10Z',payment_amount_cents:300000},
  ];
  const {byDriver}=companyPayOverview(['a','b'],{receipts,payStatements:[]},[],now);
  assert.equal(byDriver.get('a').latest.amountCents,597463);
  assert.equal(newestPaidDriver([...byDriver.values()]).latest.weekStart,'2026-12-07');
  assert.deepEqual(byDriver.get('a').history.map(r=>r.amountCents),[597463,670328]);
});

test('the open week shows delivered gross only when complete and never invents an amount payable',()=>{
  const now=Date.parse('2026-12-19T19:00Z');
  const row={weekStart:'2026-12-14',status:'draft'};
  const loads=[280000,290000,200000].map((gross_cents,id)=>({id,operator_id:'a',gross_cents,
    actual_delivery_date:'2026-12-16',load_type:'FREIGHT'}));
  const driver={operatorId:'a',loads,tripStates:[{completed:true},{completed:true},{completed:false}]};
  assert.deepEqual(draftWithDeliveries(row,driver,{},now),{...row,deliveredCents:570000});
  for(const source of [null,{activeLimited:true},{recentUnavailable:true}])
    assert.equal(draftWithDeliveries(row,driver,source,now),row);
  const paid={...row,status:'paid'};
  assert.equal(draftWithDeliveries(paid,driver,{},now),paid);
});

test('transient failures get one fresh read, permissions and permanent failures never replay',async()=>{
  for(const bad of [{status:503,error:{}},{error:{code:'57014'}},{error:{message:'Failed to fetch'}}]){
    let calls=0;
    const ok={data:[1]};
    assert.equal(await retryInboxRead(()=>++calls===1?bad:ok,{delayMs:1}),ok);
    assert.equal(calls,2);
  }
  for(const bad of [{status:403,error:{message:'Network'}},{error:{code:'42501'},status:500},
    {status:429,error:{}},{error:{message:'Bad request'}}]){
    let calls=0;
    assert.equal(await retryInboxRead(()=>{calls++;return bad;},{delayMs:1}),bad);
    assert.equal(calls,1);
  }
  let attempts=0;
  await assert.rejects(retryInboxRead(()=>{attempts++;throw Error('Network error');},{delayMs:1}),/Network/);
  assert.equal(attempts,2);
});

test('a timed out query is aborted then retried once, with a fresh request',async()=>{
  let calls=0,signal;
  const ok=await retryInboxRead(()=>++calls===1?{abortSignal(s){signal=s;return new Promise(()=>{});}}:{data:[]},
    {timeoutMs:10,delayMs:1});
  assert.equal(signal.aborted,true);
  assert.deepEqual(ok.data,[]);
  await assert.rejects(retryInboxRead(()=>assert.fail(),{until:0}),/timed out/);
});

test('a transient draft outage retries that read only and preserves the rest of Today',async()=>{
  let reads=0,drafts=0;
  const client={
    from(){reads++;return {select(){return this;},in(){return this;},order(){return this;},limit(){return {data:[]};}};},
    rpc(name){assert.equal(name,'rr_lease_pod_invoice_drafts');
      return ++drafts===1?{status:502,error:{}}:{data:[]};},
  };
  const data=await readCompanyToday(client,[{id:'one'}]);
  assert.equal(reads,4);
  assert.equal(drafts,2);
  assert.deepEqual(data.warnings,[]);
});

test('leaving the review cancels the pending query and prevents another attempt',async()=>{
  let calls=0;
  const controller=new AbortController();
  const pending=retryInboxRead(()=>({abortSignal(signal){
    calls++;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
  }}),{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(calls,1);
});
