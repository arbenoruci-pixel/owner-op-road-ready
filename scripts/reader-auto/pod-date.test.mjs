import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument} from '../../packages/smart-reader-core/src/index.js';
import {applyAutomaticReading,automaticFolder,automaticPayloadMatches} from '../../lib/reader-ai/automatic.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';
import {confirmDeliveryChoice,deliveryChoice,deliveryReviewReason} from '../../lib/reader-ai/deliveryReview.js';
import {bolLoadMatch} from '../../lib/reader-ai/bolLoad.js';
import {scanWithSourceFields} from '../../packages/smart-reader-core/src/scanFields.js';

const sourceImageId='sample:front:original',number='PK-7408';
const context={documentId:'sample',groupId:'document-1',pageId:'front',sourceImageId,year:2026,userConfirmed:true,
  expectedRevision:0,imageHash:'a'.repeat(64),originalHash:'b'.repeat(64)};
const folder={id:'load',loadNo:'LOAD-1140',aliases:[{kind:'bol_number',value:number,source:'business'}]};
const row=(field,value,quote=value)=>({field,value,quote,location:'top',clear:true});
function pass(kind,delivery,fields=[]){
  return {kind,quality:'readable',mixed:false,delivery,fields:[row('bolNumber',number,'Lading No. '+number),...fields]};
}
function scan(a,b){
  const original=readDocument({documentId:'sample',pages:[{id:'front',observations:[{id:'original',source:'source-image',sourceImageId,lines:[]}]}]});
  return applyAutomaticReading(original,{...reconcileSmartReadings(a,b),imageHash:context.imageHash},context);
}
function choose(result,kind,deliveryDate=''){
  return confirmDeliveryChoice(result,{...context,kind,deliveryDate,expectedRevision:result.reviewRevision});
}

test('a number alone matches one load for review, without requiring any shipment details',()=>{
  const unsure=pass('bol','uncertain'),pod=pass('pod','receiver_stamped');
  for(const [a,b] of [[unsure,unsure],[pod,pod],[unsure,pod],[pod,unsure],[pass('bol','pickup_only'),pod]]){
    const result=scan(a,b),group=result.documents[0];
    assert.equal(group.kind,'pod');
    assert.equal(group.fields.bolNumber.value,number);
    assert.equal(result.automaticReading.ready,false);
    assert.equal(result.automaticReading.date,'');
    assert.ok(deliveryChoice(result,group));
    assert.ok(deliveryReviewReason(result,'pod','2026-06-11'));
    assert.equal(automaticFolder(result,[folder]),null);
    assert.equal(bolLoadMatch(result,[folder]).loadNo,folder.loadNo);
    assert.equal(bolLoadMatch(result,[folder,{...folder,id:'other',loadNo:'OTHER-1'}]).loadNo,'');
    const confirmed=choose(result,'pod','2026-06-11');
    assert.equal(deliveryReviewReason(confirmed,'pod','2026-06-11'),'');
    assert.ok(deliveryReviewReason(confirmed,'pod','2026-06-12'));
    assert.ok(deliveryReviewReason(choose(result,'pod'),'pod',''));
    assert.equal(confirmed.documents[0].fields.bolNumber.value,number);
    assert.equal(confirmed.documents[0].fields.deliveryDate.correction.origin,'human');
    assert.equal(deliveryReviewReason(choose(result,'bol'),'bol',''),'');
    assert.equal(choose(result,'bol').documents[0].fields.bolNumber.value,number);
  }
});

test('an unreadable receipt date cannot turn a POD into an auto-filed BOL or reuse a pickup date',()=>{
  const shared=[row('shipper','Sample Works'),row('consignee','Demo Distribution'),row('documentDate','04/14/2026','Ship Date 04/14/2026'),
    row('poNumber','1239876'),row('carrier','Freight Carrier'),row('trailerNumber','42')];
  const passA=pass('pod','receiver_signed',[...shared,row('deliveryDate','04/15/2026','Received by')]);
  const passB=pass('pod','receiver_stamped',[...shared,row('deliveryDate','04/15/2026','Received 04/15/2026')]);
  const result=scan(passA,passB),g=result.documents[0];
  assert.equal(result.automaticReading.date,'');
  assert.equal(g.fields.deliveryDate.value,null);
  assert.equal(g.fields.documentDate.value,'2026-04-14');
  assert.equal(g.fields.bolNumber.value,number);
  assert.equal(automaticPayloadMatches(result,{},'pod'),false);
  const analysis={fields:{deliveryDate:'2026-04-15'}};
  assert.equal(scanWithSourceFields(analysis,{analysis,result},'pod').fields.deliveryDate,undefined);
  const confirmed=choose(result,'pod','2026-04-16');
  assert.equal(scanWithSourceFields(analysis,{analysis,result:confirmed},'pod').fields.deliveryDate,'2026-04-16');
  assert.equal(confirmed.documents[0].fields.bolNumber.value,number);
  assert.equal(confirmed.automaticReading.ready,false);
  assert.equal(deliveryChoice(confirmed,confirmed.documents[0]),false);
  for(const f of shared)assert.deepEqual(confirmed.documents[0].fields[f.field],g.fields[f.field]);
});

test('clear pickup stays BOL, a completed POD stays POD, and PO alone cannot auto-file either',()=>{
  const fields=[row('documentDate','04/14/2026'),row('shipper','Sample Works'),row('consignee','Demo Distribution'),row('poNumber','1239876')];
  for(const p of [pass('bol','pickup_only',fields),pass('pod','receiver_signed',[...fields,row('deliveryDate','04/15/2026')])]){
    const result=scan(p,p);
    assert.equal(result.automaticReading.ready,true);
    assert.equal(result.documents[0].kind,p.kind);
    assert.equal(deliveryChoice(result,result.documents[0]),false);
    assert.equal(automaticFolder(result,[folder]).loadNo,folder.loadNo);
    assert.equal(automaticFolder(result,[{...folder,aliases:[{kind:'po_number',value:'1239876'}]}]),null);
  }
});

test('a mixed or unrelated reading never suggests a signed POD from the title alone',()=>{
  const a=pass('bol','uncertain');
  for(const b of [{...a,mixed:true},{...a,kind:'invoice',fields:[]},{...a,quality:'partial'}]){
    const result=scan(a,b);
    assert.equal(result.automaticReading.ready,false);
    assert.equal(result.automaticReading.needsDeliveryReview,undefined);
    assert.equal(automaticFolder(result,[folder]),null);
  }
});
