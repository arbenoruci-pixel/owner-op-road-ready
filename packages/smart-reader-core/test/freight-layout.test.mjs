import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,confirmField} from '../src/index.js';
import {confirmPageField} from '../src/recovery.js';
import {candidateFreightLayouts,learnFreightLayout,mergeFreightLayouts,freightLayoutHints} from '../src/freightLayout.js';

const forms={
  bol:['BILL OF LADING','TRAILER #','trailerNumber','Ship From: Example Mill','Ship To: Example Market'],
  pod:['PROOF OF DELIVERY','PO #','poNumber','BOL No: B-204','Received by: Example Receiver'],
  rate_confirmation:['RATE CONFIRMATION','LOAD','loadNumber','Broker: Example Brokerage','Carrier: Example Transport','Shipper: Example Mill','Consignee: Example Market','Total Carrier Pay $2400.00'],
};
function scan(kind,value='09018456',header=forms[kind][1]){
  const [title,,,...rest]=forms[kind];
  const lines=[title,header,value,...rest].map((text,i)=>({text,confidence:.95,
    box:{x:.4,y:[.05,.2,.22][i]??.35+i*.03,width:.1,height:.015}}));
  return readDocument({documentId:'local-document',pages:[{observations:[
    {source:'existing-phone-ocr',sourceImageId:'photo',lines},
    {source:'source-image',sourceImageId:'local-document:page-1:original',lines:[]},
  ]}]});
}
function confirm(result,rawValue='09018456'){
  const group=result.documents[0];
  return confirmPageField(result,{documentId:result.documentId,groupId:group.id,field:forms[group.kind][2],rawValue,
    pageId:'page-1',sourceImageId:'local-document:page-1:original',userConfirmed:true,expectedRevision:0});
}

for(const kind of Object.keys(forms))test(kind+' learns only layout from a checked page and suggests only the new value',()=>{
  const original=scan(kind),field=forms[kind][2];
  assert.deepEqual(learnFreightLayout(original),[]);
  const saved=learnFreightLayout(confirm(original));
  assert.deepEqual(saved,[{kind,field,positions:[20,3,20,10,20,11]}]);
  const current=scan(kind,'0123223'),copy=structuredClone(current);
  assert.deepEqual(freightLayoutHints(current,saved),[{field,value:'0123223',pageId:'page-1',pageNumber:1}]);
  assert.deepEqual(current,copy);
  assert.deepEqual(freightLayoutHints(confirm(current,'0123223'),saved),[]);
  assert.deepEqual(learnFreightLayout(confirm(original,'123456')),[]);
});

test('a checked OCR candidate must reference that exact cell',()=>{
  const r=scan('rate_confirmation','123456','LOAD #'),group=r.documents[0],f=group.fields.loadNumber;
  const checked=confirmField(r,{documentId:r.documentId,groupId:group.id,field:'loadNumber',rawValue:'123456',
    evidence:f.candidates[0].evidence[0],expectedRawValues:f.candidates.map(c=>c.rawValue),expectedRevision:0,userConfirmed:true});
  assert.equal(learnFreightLayout(checked).length,1);
  checked.documents[0].fields.loadNumber.correction.evidence.lineId='wrong';
  assert.deepEqual(learnFreightLayout(checked),[]);
});

test('rejects noise, automatic edits, wrong sources, mixed packets, unclear layouts and conflicts',()=>{
  const stored=learnFreightLayout(confirm(scan('bol')));
  assert.deepEqual(learnFreightLayout(confirm(scan('bol','073X'),'073X')),[]);
  const auto=confirm(scan('bol'));
  auto.documents[0].fields.trailerNumber.correction.origin='ai';
  assert.deepEqual(learnFreightLayout(auto),[]);
  for(const change of [
    (g,o,r)=>r.documents.push(g),g=>g.boundaryReview=true,g=>g.identityStatus='conflicting',
    (g,o)=>o.source='ai',(g,o)=>o.lines[1].text='Seal #',(g,o)=>o.lines[2].confidence=.31,
    (g,o)=>o.lines.push({...o.lines[2],id:'other-cell',text:'77335599'}),
    g=>g.fields.trailerNumber.candidates.push({value:'9922992'}),
  ]){
    for(const r of [scan('bol'),confirm(scan('bol'))]){
      change(r.documents[0],r.pages[0].observations[0],r);
      assert.deepEqual(learnFreightLayout(r),[]);
      assert.deepEqual(freightLayoutHints(r,stored),[]);
    }
  }
  const shifted=scan('bol');
  shifted.pages[0].observations[0].lines[0].box.x=.1;
  assert.deepEqual(freightLayoutHints(shifted,stored),[]);
  assert.deepEqual(freightLayoutHints(scan('pod'),stored),[]);
});

test('stored entries are rebuilt from bounded fields, stripping stale metadata and duplicates',()=>{
  const [entry]=learnFreightLayout(confirm(scan('pod')));
  assert.deepEqual(mergeFreightLayouts([entry,null,{...entry,kind:'unknown'},{...entry,positions:[300]}],
    [{...entry,value:'12345',photo:'none'}]),[entry]);
  assert.deepEqual(mergeFreightLayouts('invalid',null),[]);
});

test('one imported original supplies at most one anonymous vote per field; only the new page supplies a hint',()=>{
  for(const kind of ['bol','pod']){
    const first=scan(kind),second=scan(kind,'00233445'),current=scan(kind,'77665544');
    const extra=structuredClone(first.pages[0].observations[0]);
    first.pages[0].observations.push({...extra,id:'another-view',sourceImageId:'another-view'});
    for(const r of [second,current]){
      const read=r.pages[0].observations[0];
      read.source='pdf-text-layer';
      for(const line of read.lines)line.confidence=null;
    }
    const before=structuredClone(first.pages),vote=candidateFreightLayouts(first.pages,kind);
    assert.deepEqual(first.pages,before);
    assert.deepEqual(vote,[{kind,field:forms[kind][2],positions:[20,3,20,10,20,11]}]);
    const secondVote=candidateFreightLayouts(second.pages,kind);
    assert.deepEqual(secondVote,vote);
    assert.equal(freightLayoutHints(current,mergeFreightLayouts(vote,secondVote))[0].value,'77665544');
    current.documents[0].fields[forms[kind][2]].value='1112222';
    assert.deepEqual(freightLayoutHints(current,vote),[]);
  }
});

test('import rejects mismatched kinds, mixed originals, weak or unbound current-page evidence',()=>{
  const bol=scan('bol').pages,pod=scan('pod').pages;
  assert.deepEqual(candidateFreightLayouts(bol,'pod'),[]);
  assert.deepEqual(candidateFreightLayouts(pod,'bol'),[]);
  assert.deepEqual(candidateFreightLayouts(scan('rate_confirmation').pages,'rate_confirmation'),[]);
  assert.deepEqual(candidateFreightLayouts([...bol,{...pod[0],id:'second',number:2}],'bol'),[]);
  assert.deepEqual(candidateFreightLayouts([...bol,{...scan('bol','1004422').pages[0],id:'second',number:2}],'bol'),[]);
  for(const change of [
    o=>o.source='ai',o=>o.sourceImageId=null,o=>o.lines[1].box=null,o=>o.lines[2].box.y=.9,
    o=>o.lines[2].confidence=null,o=>o.lines[1].confidence=.5,o=>o.lines[0].confidence=.4,
    o=>o.lines.push({...o.lines[2],text:'1004433',id:'other'}),o=>o.lines[2].text='073X',
  ]){
    const pages=structuredClone(bol);
    change(pages[0].observations[0]);
    assert.deepEqual(candidateFreightLayouts(pages,'bol'),[]);
  }
  assert.deepEqual(candidateFreightLayouts([{observations:[{lines:null}]}],'bol'),[]);
});
