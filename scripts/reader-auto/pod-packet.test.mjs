import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../../packages/smart-reader-core/src/index.js';
import {confirmPageField} from '../../packages/smart-reader-core/src/recovery.js';
import {confirmReviewedKind} from '../../lib/reader-ai/confirm.js';
import {receiptPages,confirmPodPacket,checkedPodPacket,packetLoadReady} from '../../lib/reader-ai/podPacket.js';

const documentId='packet-sample',deliveryDate='2026-07-18',shipDate='2026-07-16';
const ids=['0900101','0900102','0900103'];
const cities=['ONE, OH 12345','TWO, NY 12346','THREE, IL 12347'];
const cell=(text,x,y,width=.08,confidence=.97)=>({text,box:{x,y,width,height:.012},confidence});
function form(i){
  return [
    cell('BILL OF LADING - COPY',.07,.02,.33),cell("SHIPPER'S NO.",.79,.02),cell(ids[i],.80,.04),
    cell('DATE',.64,.05),cell('07/16/2026',.65,.068),cell('SHIPPER',.02,.15),
    cell('Sample Bakery LLC',.23,.15,.18),cell('CONSIGNEE',.48,.15),cell(cities[i],.60,.21,.2),
    cell('PACKAGES',.03,.25),cell('PO# 07100'+i,.25,.27),cell(String(20+i),.05,.4),
    cell('TOTAL WEIGHT:',.41,.40,.14),cell((800+i)+'.50 LBS',.62,.40,.14),
    cell('Receiver Print J Sample Date ...',.22,.45,.35,.46),
    cell('PROOF OF DELIVERY MUST ACCOMPANY ALL BILLS FOR PAYMENT',.17,.7,.65),
  ];
}
function fixture(){
  const sources={},pages=ids.map((_,i)=>{
    const id='p'+(i+1),prefix=documentId+':'+id+':';
    sources[prefix+'original']={name:'example-'+i+'.jpg'};
    return {id,number:i+1,observations:[
      ...['clean','raw'].map(pass=>({id:pass,sourceImageId:prefix+pass,lines:form(i)})),
      {id:'original',sourceImageId:prefix+'original',source:'source-image',lines:[]},
    ]};
  });
  const result=readDocument({documentId,pages});
  const analysis={aiClassification:{pages:pages.map((p,i)=>({pageNumber:p.number,result:{
    kind:i===1?'bol':'pod',delivery:'receiver_signed',mixed:false,verified:false}}))}};
  const req={documentId,deliveryDate,userConfirmed:true,expectedRevision:result.reviewRevision,analysis,sources};
  return {result,req};
}
function edit(result,i){
  const pageId=result.pages[i].id;
  return {documentId,groupId:result.documents[i].id,pageId,sourceImageId:documentId+':'+pageId+':original',
    userConfirmed:true,expectedRevision:result.reviewRevision};
}

test('separate numbered copies retain each page, source, ship date and reference on human POD confirmation',()=>{
  const {result,req}=fixture(),before=structuredClone(result);
  assert.equal(result.documents.length,3);
  assert.deepEqual(receiptPages(result,req.analysis,req.sources).map(r=>r.number),ids);
  assert.equal(checkedPodPacket(result,req.analysis),null);
  const next=confirmPodPacket(result,req);
  assert.deepEqual(result,before);
  assert.equal(checkedPodPacket(next,req.analysis)?.deliveryDate,deliveryDate);
  for(const [i,g] of next.documents.entries()){
    const previous=result.documents[i],pageId=result.pages[i].id;
    assert.equal(previous.kind,'bol');assert.equal(g.kind,'pod');
    assert.deepEqual(g.pageIds,[pageId]);assert.equal(g.canAutoFile,false);
    assert.equal(g.typeCorrection.origin,'human');
    assert.equal(g.typeCorrection.sourcePage.sourceImageId,documentId+':'+pageId+':original');
    assert.equal(g.fields.deliveryDate.value,deliveryDate);
    assert.equal(g.fields.deliveryDate.correction.sourcePage.pageId,pageId);
    assert.equal(g.fields.deliveryDate.correction.origin,'human');
    assert.equal(g.fields.deliveredTo.value,null);
    for(const [key,value] of Object.entries({shipperNumber:ids[i],documentDate:shipDate,printedDestination:cities[i],poNumber:'07100'+i})){
      for(const group of [previous,g]){
        const field=group.fields[key];
        assert.equal(field.value,value,key);
        for(const c of field.candidates)for(const ref of c.evidence)assert.equal(resolveEvidence(next,ref).page.id,pageId);
      }
    }
    assert.equal(g.fields.loadNumber?.value??null,null);
    assert.equal(g.fields.bolNumber?.value??null,null);
  }
});

test('only the current complete originals and a valid explicit date support a single confirmation',()=>{
  const {result,req}=fixture();
  for(const change of [{documentId:'stale'},{userConfirmed:false},{expectedRevision:1},{sources:undefined},
      {deliveryDate:''},{deliveryDate:'2026-02-30'},{deliveryDate:'07/18/2026'}])
    assert.throws(()=>confirmPodPacket(result,{...req,...change}),JSON.stringify(change));
  for(const [i,page] of result.pages.entries()){
    const copy=structuredClone(result),sources={...req.sources};
    delete sources[documentId+':'+page.id+':original'];
    assert.throws(()=>confirmPodPacket(result,{...req,sources}));
    copy.pages[i].observations.at(-1).sourceImageId='other:'+page.id+':original';
    assert.throws(()=>confirmPodPacket(copy,req));
  }
});

test('a prior edit is preserved, a prior type decision or different receipt date cannot be overwritten',()=>{
  const {result,req}=fixture();
  const edited=confirmPageField(result,{...edit(result,1),field:'carrier',rawValue:'Sample Freight'});
  assert.throws(()=>confirmPodPacket(edited,req));
  const next=confirmPodPacket(edited,{...req,expectedRevision:edited.reviewRevision});
  assert.equal(next.documents[1].fields.carrier.value,'Sample Freight');
  assert.equal(next.documents[1].fields.carrier.correction.origin,'human');
  const keep=confirmReviewedKind(result,{...edit(result,1),kind:'bol'});
  assert.throws(()=>confirmPodPacket(keep,{...req,expectedRevision:keep.reviewRevision}));
  const changed=confirmPageField(next,{...edit(next,2),field:'deliveryDate',rawValue:'2026-07-19'});
  assert.equal(checkedPodPacket(changed,req.analysis),null);
  assert.throws(()=>confirmPodPacket(changed,{...req,expectedRevision:changed.reviewRevision}));
  assert.equal(changed.documents[2].fields.deliveryDate.value,'2026-07-19');
});

test('mixed, missing, repeated, reordered or unresolved pages keep their individual review path',()=>{
  const {result,req}=fixture();
  for(const change of [
    r=>{r.unreadablePageIds=['p3'];},r=>{r.documents[1].boundaryReview=true;},
    r=>{r.documents[1].fields.shipperNumber.value=ids[0];},r=>{r.documents[1].fields.shipperNumber.status='needs_review';},
    r=>{r.documents.reverse();},r=>{r.pages.pop();},r=>{r.documents[1].kind='invoice';},
    r=>{delete r.documents[1].deliveryReview;},r=>{r.documents[2].identityStatus='conflicting';},
    (_,a)=>{a.aiClassification.pages[1].result.mixed=true;},(_,a)=>{a.aiClassification.pages[1].result.kind='invoice';},
    (_,a)=>{a.pageReadingV110328={unreadablePages:[1]};},(_,a)=>{a.scanMeta={folderOriginalOnly:true};},
  ]){
    const r=structuredClone(result),analysis=structuredClone(req.analysis);
    change(r,analysis);
    assert.equal(receiptPages(r,analysis,req.sources),null);
    assert.throws(()=>confirmPodPacket(r,{...req,analysis}));
  }
});

test('saved confirmation cannot be reused with another page, changed evidence or stale date',()=>{
  const {result,req}=fixture(),next=confirmPodPacket(result,req);
  for(const change of [
    r=>{r.podPacket.origin='machine';},r=>{r.podPacket.revision++;},r=>{r.podPacket.pages.reverse();},
    r=>{r.podPacket.pages[1].sourceImageId=r.podPacket.pages[0].sourceImageId;},
    r=>{r.documents[1].typeCorrection.sourcePage.pageId='p1';},
    r=>{r.documents[2].fields.deliveryDate.correction.origin='machine';},
    r=>{r.documents[0].fields.deliveryDate.correction.groupId='foreign';},
    r=>{r.podPacket.deliveryDate='2026-07-19';},
    r=>{for(const o of r.pages[1].observations)for(const l of o.lines)if(l.text===ids[1])l.text='0999999';},
  ]){
    const copy=structuredClone(next);change(copy);
    assert.equal(checkedPodPacket(copy,req.analysis),null);
  }
});

test('only one explicitly chosen, unambiguous load can receive the reviewed packet',()=>{
  const {result,req}=fixture(),next=confirmPodPacket(result,req),load={id:'sample-folder',loadNo:'LOAD-101'};
  const ready=(r=next,selected=load,candidates=[load],assignment='driver_selected')=>
    packetLoadReady(r,req.analysis,selected,candidates,assignment);
  assert.equal(ready(),true);assert.equal(ready(result),false);
  assert.equal(ready(next,load,[load],'automatic'),false);
  for(const candidates of [[],[load,{...load,id:'another'}],[{...load,id:'another'}],
    [{...load,brokerIdentityConflict:true}],[{...load,shipmentFiling:true}],[{...load,shipmentAmbiguous:true}]])
    assert.equal(ready(next,load,candidates),false);
  for(const field of [{status:'needs_review',value:null},{status:'confirmed',value:'LOAD-999'}]){
    const copy=structuredClone(next);copy.documents[1].fields.loadNumber=field;
    assert.equal(ready(copy),false);
  }
});
