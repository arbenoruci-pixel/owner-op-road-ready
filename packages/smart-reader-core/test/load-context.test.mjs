import test from 'node:test';
import assert from 'node:assert/strict';
import {compareConfirmedLoadContext} from '../src/loadContext.js';

const row={loadNo:'AB-013',broker:'Example Freight'};
const selectedLoad={id:'load_AB-013',loadNo:' ab-013 ',broker:'EXAMPLE FREIGHT'};
const supported=value=>({status:'supported',value,candidates:[{value,evidence:[{pageId:'p'}]}]});
const args={accountId:'owner',selectedLoad,assignment:'driver_selected'};

const quoteFor = value => ({pageId:'p',observationId:'o',lineId:'l',start:0,end:value.length,quote:value});
const identifier = value => ({kind:'identifier', status:'confirmed', value,
  label:value.startsWith('PO-') ? 'PO number' : value.startsWith('AB-') ? 'Load number' : 'BOL number',
  candidates:[{value, evidence:[quoteFor(value)]}],
  confirmation:{sourcePage:{pageId:'p',sourceImageId:'original'}}});
const saved = (type, fields) => ({
  id:type+'-saved', type, canonicalLoadId:selectedLoad.id, canonicalLoadNo:row.loadNo, broker:row.broker,
  status:'verified', reviewStatus:'verified', stopSequence:1,
  extracted:{loadAssignmentStatusV11037:'driver_selected', readerAnalysisV1:{
    version:1, documentId:'review-'+type, mixed:false, selection:{type,loadNo:row.loadNo,assignment:'driver_selected'},
    groups:[{kind:type, pageIds:['p'], fields}], pages:[{id:'p',sourceImageIds:['original']}],
  }},
});
const bol = saved('bol', {bolNumber:identifier('BOL-013'), poNumber:identifier('PO-13')});
const rate = saved('rate_confirmation', {loadNumber:identifier('AB-013'), totalRate:identifier('75')});
const pod = {kind:'pod', pageIds:['p'], fields:{
  bolNumber:supported('BOL-013'), poNumber:supported('PO13'), loadNumber:{status:'missing'}}};
const device = {uid:'owner', active:true, receive:false};
const local = changes => compareConfirmedLoadContext({...args, device, documents:[bol], group:pod, ...changes});

test('only human-confirmed references cross between explicitly assigned BOL, POD and Rate Con', () => {
  const before = JSON.stringify([bol,rate,pod]);
  assert.deepEqual(local({documents:[bol,rate]}), {loadNo:'ab-013',broker:'EXAMPLE FREIGHT',
    documentKinds:['bol','rate_confirmation'], checks:[
      {key:'bolNumber',status:'match',expected:'BOL-013'},
      {key:'poNumber',status:'different',expected:'PO-13'},
      {key:'loadNumber',status:'missing',expected:'AB-013'}]});
  assert.equal(JSON.stringify([bol,rate,pod]),before);
  const signed = saved('pod', {loadNumber:identifier('AB-013'),bolNumber:identifier('BOL-013')});
  const group={kind:'rate_confirmation',pageIds:['p'],fields:{loadNumber:supported('AB013')}};
  assert.deepEqual(local({documents:[signed],group}).checks,[{key:'loadNumber',status:'different',expected:'AB-013'}]);
  assert.equal(local({documents:[signed],group:{...pod,kind:'bol'}}).checks[0].key,'bolNumber');
});

test('rejects another owner, implicit filing, wrong stop, stale records and conflicting versions', () => {
  for (const changes of [{device:null},{device:{...device,receive:true}}, {device:{...device,active:false}},
    {accountId:'other'}, {assignment:'automatic'}, {currentId:bol.id}, {currentDocumentId:'review-bol'},
    {currentId:'client-bol',documents:[{...bol,clientDocumentId:'client-bol'}]}, {documents:[bol,saved('bol',{bolNumber:identifier('BOL-999')})]}])
    assert.equal(local(changes),null);
  const multiple = {...selectedLoad, stops:[{type:'delivery'},{type:'delivery'}]};
  assert.equal(local({selectedLoad:multiple,stopSequence:2}),null);
  assert.equal(local({selectedLoad:multiple,stopSequence:1}).checks.length,2);
  for (const patch of [{canonicalLoadId:'foreign'},{canonicalLoadNo:'AB013'},{broker:'Elsewhere'},
    {status:'needs_review'}, {deleted:true}, {deletedAt:1}, {reviewStatus:'unverified'}])
    assert.equal(local({documents:[{...bol,...patch}]}),null);
  for (const patch of [{mixed:true},{selection:{type:'bol',loadNo:row.loadNo,assignment:'automatic'}},
    {pages:[]},{pages:[{id:'p',sourceImageIds:['different']}]}]) {
    const doc = structuredClone(bol);
    Object.assign(doc.extracted.readerAnalysisV1,patch);
    assert.equal(local({documents:[doc]}),null);
  }
});

test('ignores unconfirmed, AI-only and mislabeled fields even when the document was verified', () => {
  const machine = identifier('BOL-013');
  machine.confirmation.origin = 'machine';
  for (const field of [machine, supported('BOL-013'), identifier('BOL-013 extra text'),identifier('N/A'),identifier('0000'),
    {...identifier('073X'),candidates:[]}, {...identifier('073X'),value:'BOL-013'},
    {...identifier('BOL-013'),label:'PO number'},
    {...identifier('BOL-013'),candidates:[{value:'BOL-013',evidence:[quoteFor('BOL-014')]}]},
    {...identifier('BOL-013'),kind:'party'}, {...identifier('BOL-013'),confirmation:{}}])
    assert.equal(local({documents:[saved('bol',{bolNumber:field})]}),null);
  const quote = {...identifier('BOL-013'),confirmation:{evidence:quoteFor('BOL-013')}};
  assert.equal(local({documents:[saved('bol',{bolNumber:quote})]}).checks[0].status,'match');
});

test('real projections reuse a confirmed printed reference but never a typed guess',async () => {
  const {readDocument,textObservation} = await import('../src/index.js');
  const {confirmPageField} = await import('../src/recovery.js');
  const {createAnalysisProjection} = await import('../src/analysisProjection.js');
  function project(type, number) {
    const analysis = {type:{id:type}};
    const heading = type === 'bol' ? 'BILL OF LADING' : 'PROOF OF DELIVERY\nRECEIVED BY: Example Receiver';
    const text = heading+'\nBOL NUMBER: B-431\nSHIP FROM: Example Sender\nSHIP TO: Example Receiver';
    let result = readDocument({documentId:type,pages:[{id:'p',observations:[{...textObservation(text),sourceImageId:'original'}]}]});
    if (number) result = confirmPageField(result,{documentId:type,groupId:'document-1',pageId:'p',sourceImageId:'original',
      expectedRevision:0,userConfirmed:true,field:'bolNumber',rawValue:number});
    return createAnalysisProjection({analysis,review:{analysis,result},selectedType:type,
      selectedLoadNo:row.loadNo,assignment:'driver_selected'});
  }
  const doc = structuredClone(bol), group = project('pod').groups[0];
  doc.extracted.readerAnalysisV1 = project('bol','B-431');
  assert.deepEqual(local({documents:[doc],group}).checks,[{key:'bolNumber',status:'match',expected:'B-431'}]);
  doc.extracted.readerAnalysisV1 = project('bol','073X');
  assert.equal(local({documents:[doc],group}),null);
});
