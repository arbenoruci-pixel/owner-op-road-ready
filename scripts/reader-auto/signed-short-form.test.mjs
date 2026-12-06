import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../../packages/smart-reader-core/src/index.js';
import {confirmPageField,filingTypeForReview,savedReadingReview} from '../../packages/smart-reader-core/src/recovery.js';
import {scanWithSourceFields} from '../../packages/smart-reader-core/src/scanFields.js';
import {partialShippingPage} from '../../packages/smart-reader-core/src/shortFormDelivery.js';
import {deliveryChoice,confirmDeliveryChoice} from '../../lib/reader-ai/deliveryReview.js';
import {applyAutomaticReading,automaticFolder} from '../../lib/reader-ai/automatic.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';

const documentId='sample',pageId='p',groupId='document-1',sourceImageId='sample:p:original';
const req={documentId,pageId,groupId,sourceImageId,expectedRevision:0,userConfirmed:true,kind:'pod',deliveryDate:'2026-04-18'};
const cell=(text,x,y,width=.12,confidence=.96)=>({text,box:{x,y,width,height:.012},confidence});
function fixture({note=true,partial=false,extra=[]}={}){
  const lines=[
    cell('STRAIGHT BILL OF LADING - SHORT FORM - Original - Not Negotiable Deliver to: Sample stores',.04,.03,.9),
    cell('BOL: BX-0123',.54,.13),cell('Shipment: 782345',.73,.13),cell('Company: Sample Factory',.35,.15),
    cell('04/16/2026',.35,.13),cell('Qty Type Weight',.07,.42,.17),
    cell('12 Box 500 LB',.07,.44),cell('9 Box 2,600 LB',.07,.46),
    ...(note?[cell('M Smi',.11,.66,.12,.46),cell('Apr 18th',.45,.66,.12,.72)]:[]),
    cell("Carrier's liability is limited",.07,.82),cell('Shipper signature: Sample Plant',.05,.91),
    cell('DATE RECEIVED: 04/16/2026',.72,.93),...(partial?[cell('Page 10f 3',.78,.08)]:[]),...extra,
  ];
  return readDocument({documentId,pages:[{id:pageId,observations:[{id:'clean',sourceImageId:'sample:p:clean',lines},{id:'original',sourceImageId,lines:[]}]}]});
}
function vision(result,{kind='bol',delivery='uncertain',weight=''}={}){
  const fields=Object.entries({bolNumber:'BX-0123',documentDate:'04/16/2026',shipper:'Sample Factory',consignee:'Sample Store',
    ...(kind==='pod'?{deliveryDate:'04/18/2026'}:{}),...(weight?{weight}:{})}).map(([field,value])=>({field,value,location:'top',quote:field+' '+value,clear:true}));
  const pass={kind,delivery,quality:'readable',mixed:false,fields};
  const ctx={...req,imageHash:'a'.repeat(64),originalHash:'b'.repeat(64),year:2026};
  return applyAutomaticReading(result,{...reconcileSmartReadings(pass,pass),imageHash:ctx.imageHash},ctx);
}
test('a separate note asks for receiver confirmation without filing a pickup or guessing a date',()=>{
  const r=vision(fixture()),g=r.documents[0];
  assert.equal(g.kind,'bol');assert.equal(deliveryChoice(r,g),true);assert.equal(r.automaticReading.ready,false);
  for(const ref of g.deliveryReview.evidence)assert.ok(resolveEvidence(r,ref));
  assert.equal(automaticFolder(r,[{loadNo:'AAA',aliases:[{kind:'bol_number',value:'BX-0123'}]}]),null);
  const before=structuredClone(r),next=confirmDeliveryChoice(r,req);
  assert.deepEqual(r,before);assert.equal(filingTypeForReview(savedReadingReview(next)),'pod');
  assert.equal(next.automaticReading.ready,false);assert.equal(next.documents[0].typeCorrection.origin,'human');
  assert.equal(next.documents[0].fields.deliveredTo.value,null);
  const analysis={fields:{loadNo:'782345',references:[{kind:'load_number',value:'782345'}]}};
  const f=scanWithSourceFields(analysis,{analysis,result:next},'pod').fields;
  assert.equal(f.loadNo,undefined);assert.equal(f.shipmentNumber,'782345');assert.equal(f.bolNo,'BX-0123');
  assert.equal(f.weight,'3100 LB');assert.equal(f.totalUnits,'21');assert.equal(f.deliveryDate,'2026-04-18');assert.equal(f.documentDate,'2026-04-16');
  assert.equal(confirmDeliveryChoice(r,{...req,deliveryDate:''}).documents[0].fields.deliveryDate.value,null);
  assert.equal(confirmDeliveryChoice(r,{...req,kind:'bol'}).documents[0].kind,'bol');
});
test('only the current original and an explicit choice can carry checked fields from BOL to POD',()=>{
  const r=fixture();
  for(const changes of [{userConfirmed:false},{expectedRevision:9},{sourceImageId:'sample:p:clean'},{documentId:'another'},{pageId:'foreign'},{deliveryDate:'2026-02-31'}])
    assert.throws(()=>confirmDeliveryChoice(r,{...req,...changes}));
  const checked=confirmPageField(r,{...req,field:'carrier',rawValue:'Reviewed Freight'});
  const next=confirmDeliveryChoice(checked,{...req,expectedRevision:1});
  assert.equal(next.documents[0].fields.carrier.value,'Reviewed Freight');
  assert.equal(next.documents[0].fields.carrier.correction.origin,'human');
  assert.equal(deliveryChoice(next,next.documents[0]),false);
});
test('pickup footer alone and scheduled dates do not suggest a signed receipt',()=>{
  for(const r of [fixture({note:false}),fixture({extra:[cell('Delivery appointment',.18,.58)]}),fixture({extra:[cell('Driver signature',.09,.6)]})]){
    assert.equal(r.documents[0].kind,'bol');assert.equal(deliveryChoice(r,r.documents[0]),false);
  }
});
test('partial page counts and conflicting weights prevent automatic filing even on a recognized POD',()=>{
  const args={kind:'pod',delivery:'receiver_signed'};
  const partial=vision(fixture({partial:true}),args);
  assert.deepEqual(partialShippingPage(partial.pages[0]),{current:1,total:3});
  assert.equal(partial.automaticReading.ready,false);
  const wrong=vision(fixture(),{...args,weight:'500 LB'});
  assert.equal(wrong.automaticReading.ready,false);assert.equal(wrong.documents[0].fields.weight.value,null);
  const clear=vision(fixture(),args);
  assert.equal(clear.automaticReading.ready,true);assert.equal(clear.documents[0].kind,'pod');
  assert.equal(clear.documents[0].fields.weight.status,'supported');assert.equal(clear.documents[0].fields.weight.value,'3100 LB');
});
