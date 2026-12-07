import {test} from 'node:test';
import assert from 'node:assert/strict';
import {invoiceSteps} from '../../app/operator/invoiceSteps.js';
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
