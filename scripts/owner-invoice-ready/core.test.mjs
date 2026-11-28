import assert from 'node:assert/strict';
import {test} from 'node:test';
import {invoiceEvidence} from '../../source/src/modules/owneros/invoiceEvidence.js';
import {billingReadinessV102} from '../../source/src/modules/owneros/ownerOpsStoreV102.js';
import {planInvoiceSubmission,invoiceSourcesChanged} from '../../source/src/modules/owneros/invoiceSubmissionV110320.js';

const load={id:'row1',loadNo:'RR-82002',broker:'QA Broker',gross:2100,billingEmail:'qa@example.test',status:'delivered'};
const profile={carrierName:'QA Carrier'};
const doc=(id,type,extra={})=>({id,load_no:load.loadNo,type,status:'verified',...extra});
const rate=doc('rate','rate_confirmation'), bol=doc('bol','bol');
const pod=doc('pod-1','pod',{podSigned:true});
const a={type:'delivery',id:'receiver-A',deliverySequence:1,status:'completed'};
const b={type:'delivery',id:'receiver-B',deliverySequence:2,status:'completed'};
const pa={...pod,stopId:a.id},pb={...pod,id:'pod-2',stopId:b.id};
function eligible(row,docs,expected,guides=[],businessStore={}) {
  const r=billingReadinessV102(row,docs,businessStore,guides);
  assert.equal(r.ready,expected,r.missing.map(i=>i.label).join(', '));
  const plan=()=>planInvoiceSubmission({load:row,documents:docs,profile,guides,businessStore});
  if(expected) assert.equal(plan().invoice.total,2100);
  else assert.throws(plan,/Complete before invoicing/);
}

test('a complete single delivery with the reviewed Ratecon, BOL and signed POD is eligible',()=>{
  eligible(load,[rate,bol,pod],true);
  eligible({...load,status:'submitted',operationalStatus:'delivered'},[rate,bol,pod],true);
  eligible({...load,status:'submitted'},[rate,bol,pod],false);
  eligible({...load,status:'booked',deliveryDate:'2026-11-02'},[rate,bol,pod],false);
  eligible(load,[rate,bol,{...pod,podSigned:false}],false);
  eligible(load,[{...rate,status:'needs_review'},bol,pod],false);
  eligible(load,[rate,{...bol,status:'rejected'},pod],false);
  eligible(load,[rate,bol,{...pod,folderScanReview:{requestedType:'pod'}}],false);
  eligible(load,[rate,bol,{...pod,extracted:{folderScanFiling:{folderLoadId:'deleted-row'}}}],false);
  eligible(load,[rate,bol,{...pod,folderScanFiling:{folderLoadId:load.id}}],true);
  eligible({...load,status:'archived',documentTransferEvidence:{originalStatus:'completed'}},[rate,bol,pod],true);
  eligible({...load,status:'archived',documentTransferEvidence:{originalStatus:'booked'}},[rate,bol,pod],false);
  eligible(load,[rate,bol,pod],false,[],{expenses:[{loadNo:load.loadNo,category:'lumper',receiptAttached:false}]});
});

test('current stable receiver IDs retain proof across address, appointment and order amendments',()=>{
  const docs=[rate,bol,pa,pb];
  const row={...load,stops:[a,b]};
  eligible(row,docs,true);
  eligible({...row,stops:[{...b,deliverySequence:1,date:'2026-11-20'}, {...a,deliverySequence:2,address:'Corrected St'}]},docs,true);
  const added={type:'delivery',id:'receiver-added',deliverySequence:3,status:'planned'};
  eligible({...row,stops:[a,added,b]},docs,false);
  eligible({...row,stops:[a,{...added,status:'completed'},b]},docs,false);
  eligible({...row,stops:[a,added,b]},[...docs,doc('p3','pod',{stopId:added.id,podSigned:true})],false);
  eligible({...row,stops:[a,{...added,status:'completed'},b]},[...docs,doc('p3','pod',{stopId:added.id,podSigned:true})],true);
  eligible(row,[rate,bol,pa,{...pb,stopId:a.id}],false);
  eligible(row,[rate,bol,{...pa,sha256:'a'.repeat(64)},{...pb,sha256:'a'.repeat(64)}],false);
  const positional=[{...a,id:'delivery_2'},{...b,id:'delivery_3'}];
  eligible({...row,stops:positional},[rate,bol,{...pa,stopId:'delivery_2'},{...pb,stopId:'delivery_3'}],false);

  eligible(row,[rate,bol,pa,{...pb,status:'needs_review'}],false);
  eligible(row,[rate,bol,{...pa,stopId:undefined,stopSequence:1},pb],false);
  eligible({...load,stops:[b]},[rate,bol,pa],false);
  eligible({...load,stops:[b]},[rate,bol,pod],true);
});

test('owner guide progress, partial completion and newly added guide stops',()=>{
  const stops=[{...a,status:undefined},{...b,status:undefined}];
  const row={...load,stops};
  const guide={loadNo:load.loadNo,stops,completedStopIds:['1','2']};
  eligible(row,[rate,bol,pa,pb],true,[guide]);
  eligible(row,[rate,bol,pa,pb],false,[]);
  eligible(row,[rate,bol,pa,pb],false,[{...guide,completedStopIds:['1']}]);
  eligible(row,[rate,bol,pa,pb],false,[{...guide,stops:[...stops,{type:'delivery',id:'added',deliverySequence:3}]}]);
  eligible({...load,stops:[a,{role:'trailer_return',type:'delivery',id:'trailer'}]},[rate,bol,pa],true);
});

test('TONU requires accepted contract evidence, and changed packet data invalidates a previous preview',()=>{
  eligible({...load,status:'cancelled',documentWorkflowStage:'tonu'},[rate],true);
  eligible({...load,status:'cancelled'},[rate],false);
  const original={load,documents:[rate,bol,pod]};
  assert.equal(invoiceSourcesChanged(original,{...original,documents:[bol,pod,rate]}),false);
  assert.equal(invoiceSourcesChanged(original,{...original,load:{...load,gross:2200}}),true);
  assert.equal(invoiceSourcesChanged(original,{...original,documents:[rate,bol,pa,pb]}),true);
  assert.equal(invoiceEvidence(load,[rate,bol,pod]).docs.length,3);
});
