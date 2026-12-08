import {test} from 'node:test';
import assert from 'node:assert/strict';
import {invoiceSteps,completedDeliveryDay,finalProofsMatch} from '../../app/operator/invoiceSteps.js';
const route=[1,2,3].map(number=>({kind:'delivery',number,pods:[{id:String(number)}]}));
const draft={gross_cents:123456,deliveries:{total:3,covered:[{delivery:1,document_id:'1'},{delivery:2,document_id:'2'}]},notifications:['1','2','3','4'].map((document_id,i)=>({document_id,file_name:'POD-Delivery-'+Math.min(i+1,3)+'.pdf',review_status:i<2?'APPROVED':'PENDING'}))};
test('three stops with four files keeps both choices and requires stop three',()=>{
  const s=invoiceSteps(draft,route);
  assert.equal(s.total,3);assert.equal(s.verifiedCount,2);assert.equal(s.hint,'Review delivery 3');
  assert.deepEqual(s.groups.map(g=>g.files.length),[1,1,2]);assert.ok(s.groups[2].final);
  assert.equal(s.groups[2].files[1].linked,false);assert.equal(s.groups[2].verified,false);
});
test('routing beats filenames and only evidence counts',()=>{
  const s=invoiceSteps({...draft,deliveries:{}},route.map(r=>r.number===2?{...r,pods:[{id:'2'},{id:'4'}]}:r));
  assert.equal(s.verifiedCount,0);assert.equal(s.groups[1].files.length,2);
  assert.ok(invoiceSteps(draft,route.slice(0,2)).conflict);
  assert.equal(invoiceSteps({...draft,deliveries:{}},[]).total,0);
});
test('an unverified load amount does not release the rate',()=>{
  assert.equal(invoiceSteps({...draft,gross_cents:null},route).rate,false);
  assert.equal(invoiceSteps({...draft,blocking_reasons:['Verify the current rate confirmation']},route).rate,false);
});
test('the next shortcut opens the first pending original for the linked stop only',()=>{
  const docs=[
    {document_id:'copy',review_status:'REJECTED',file_name:'POD-Delivery-3.pdf'},
    {document_id:'extra',review_status:'PENDING',addendum:true,file_name:'POD-Delivery-3.pdf'},
    {document_id:'3',review_status:'PENDING',file_name:'POD-Delivery-2.pdf'},
  ];
  const model=invoiceSteps({...draft,notifications:docs},route);
  assert.equal(model.hint,'Review delivery 3');
  assert.equal(model.nextFile.document_id,'3');
  assert.equal(model.pending,1);
  assert.equal(invoiceSteps({...draft,notifications:docs.slice(0,2)},route).nextFile,undefined);
});
test('only completed receiver-local delivery dates qualify for one-step approval',()=>{
  const now=new Date('2026-12-08T16:00:00Z');
  const stop={kind:'delivery',number:1,zone:'America/Los_Angeles',doneAt:'2026-12-08T06:30:00.123456+00:00'};
  assert.equal(completedDeliveryDay([stop],now),'2026-12-07');
  assert.equal(completedDeliveryDay([stop,{...stop,number:2,zone:'America/Detroit'}],now),'2026-12-08');
  for(const change of [{zone:null},{zone:'invalid'},{doneAt:null,at:stop.doneAt},{doneAt:'2026-12-08'},
    {doneAt:'2026-12-12T00:00:00Z'},{doneAt:'2026-12-08T06:30:00'},{number:2}]){
    assert.equal(completedDeliveryDay([{...stop,...change}],now),'');
  }
  assert.equal(completedDeliveryDay([{kind:'pickup',terminalWorkflow:true},stop],now),'');
  assert.equal(completedDeliveryDay([{...stop,doneAt:null},{...stop,number:2}],now),'');
});
test('a verified final POD cannot cover a missing, pending or stale earlier stop',()=>{
  const fresh={...draft,blocking_reasons:['Confirm all delivery stops and the actual delivery date'],
    deliveries:{total:3,covered:route.map(s=>({delivery:s.number,document_id:String(s.number)}))},notifications:[]};
  const load={final_pod_id:'3'};
  assert.ok(finalProofsMatch(fresh,load,route));
  assert.equal(finalProofsMatch(fresh,{final_pod_id:'other'},route),false);
  assert.equal(finalProofsMatch({...fresh,notifications:[{review_status:'PENDING'}]},load,route),false);
  assert.equal(finalProofsMatch({...fresh,deliveries:{total:3,covered:fresh.deliveries.covered.slice(1)}},load,route),false);
  assert.equal(finalProofsMatch(fresh,load,route.slice(1)),false);
  assert.equal(finalProofsMatch({...fresh,blocking_reasons:[]},load,route),false);
});
