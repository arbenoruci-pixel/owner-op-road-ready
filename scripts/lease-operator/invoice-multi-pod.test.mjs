import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {invoiceSteps,completedDeliveryDay,batchPodApprovalPlan} from '../../app/operator/invoiceSteps.js';

// Entirely invented fixtures. Never use a real carrier, load or document ID.
const ids=[
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
];
const day='2026-12-11';
const when='2026-12-11T19:12:00Z';
const route=[
  {kind:'pickup',number:1,terminalWorkflow:true,doneAt:when,zone:'America/New_York'},
  ...ids.map((id,i)=>({kind:'delivery',number:i+1,terminalWorkflow:true,doneAt:when,
    zone:'America/New_York',pods:[{id}]})),
];
const notifications=ids.map((id,i)=>({document_id:id,sha256:String(i+1).repeat(64),
  file_name:'synthetic-delivery-'+(i+1)+'.pdf',review_status:'PENDING'}));
const draft={
  load_number:'SYNTHETIC-BATCH-001',gross_cents:123456,
  deliveries:{total:3,covered:[]},notifications,
  blocking_reasons:['Review the pending driver POD',
    'Confirm all delivery stops and the actual delivery date'],
};
const plan=(next=draft,stops=route,date=day)=>batchPodApprovalPlan(invoiceSteps(next,stops),date);

test('one explicit owner action can plan three inspected signed originals, one per completed stop',()=>{
  assert.equal(completedDeliveryDay(route,new Date('2026-12-12T00:00:00Z')),day);
  assert.deepEqual(plan().map(({delivery,id})=>({delivery,id})),ids.map((id,i)=>({delivery:i+1,id})));
  assert.equal(plan().length,3);
});

test('refuses incomplete route, conflicting stop count, no date and unverified rate',()=>{
  assert.deepEqual(plan(draft,route.map(s=>s.kind==='delivery'&&s.number===3?{...s,doneAt:null}:s),''),[]);
  assert.deepEqual(plan(draft,route,''),[]);
  assert.deepEqual(plan({...draft,deliveries:{total:4,covered:[]}}),[]);
  assert.deepEqual(plan({...draft,gross_cents:0}),[]);
  assert.deepEqual(plan({...draft,blocking_reasons:['Verify the current rate confirmation',
    'Confirm all delivery stops and the actual delivery date']}),[]);
});

test('never auto-approves ambiguous copies, unlinked pages or missing hashes',()=>{
  assert.deepEqual(plan({...draft,notifications:[...notifications,{...notifications[0],
    document_id:'44444444-4444-4444-8444-444444444444'}]}),[]);
  assert.deepEqual(plan({...draft,notifications:notifications.map((n,i)=>i===1?{...n,
    document_id:'55555555-5555-4555-8555-555555555555'}:n)}),[]);
  assert.deepEqual(plan({...draft,notifications:notifications.map((n,i)=>i===2?{...n,
    sha256:''}:n)}),[]);
  assert.deepEqual(plan({...draft,notifications:notifications.map((n,i)=>i===1?{...n,
    addendum:true}:n)}),[]);
  assert.deepEqual(plan({...draft,notifications:notifications.slice(0,2)}),[]);
  assert.deepEqual(plan({...draft,notifications:notifications.map((n,i)=>i===1?{...n,
    document_id:ids[0]}:n)}),[]);
});

test('previously covered stop is preserved while the other two are reviewed',()=>{
  const prior={...draft,deliveries:{total:3,covered:[{delivery:1,document_id:ids[0]}]},
    notifications:[{...notifications[0],review_status:'APPROVED'},...notifications.slice(1)]};
  assert.deepEqual(plan(prior).map(x=>x.delivery),[2,3]);
});

test('the multi-POD UI requires exact original checks and repeated server billing validation',()=>{
  const source=fs.readFileSync(new URL('../../app/operator/InvoiceReview.jsx',import.meta.url),'utf8');
  assert.match(source,/batchReviewed=batchPlan\.length>=2&&batchPlan\.every\(doc=>seen\.has\(doc\.id\+'\|'\+doc\.sha256\)\)/);
  assert.match(source,/onClick=\{approveBatchPods\}/);
  assert.match(source,/checkBatchSnapshot\(approved\)/);
  assert.match(source,/rr_company_confirm_pod/);
  assert.match(source,/fresh\.officeBilling\?\.status!=='none'/);
  assert.match(source,/finishApproved\(approved\.map/);
  assert.match(source,/Invoice was not finalized or sent/);
});
