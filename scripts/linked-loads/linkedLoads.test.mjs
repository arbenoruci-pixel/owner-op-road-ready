import test from 'node:test';
import assert from 'node:assert/strict';
import {projectMyLoad,linkFolders,linkMonth,linkFiles,linkedChecklist} from './linkedLoads.js';

const sha='a'.repeat(64);
const source={accountId:'owner',status:'loaded',loads:[{
  id:'one',loadNo:'007',pickup:'2026-11-30',delivery:'2026-12-02',broker:'Example',status:'delivered',
  documents:[{id:'a',loadId:'one',kind:'pod',sha256:sha,current:true},
    {id:'b',loadId:'one',kind:'invoice',name:'invoice.pdf',current:false},
    {id:'c',loadId:'one',kind:'ratecon',name:'signed.pdf',current:true},
    {id:'d',loadId:'wrong',kind:'bol'}],
}]};
const [remote]=projectMyLoad(source);
const local={id:'load:007',reference:'007',source:{id:'local',loadNo:'007',status:'booked'},documents:[{id:'file',load_no:'007',sha256:sha,type:'pod'}]};

test('owner projections include all linked originals and retain the exact load number',()=>{
  assert.equal(remote.documents.length,3);
  assert.equal(remote.reference,'007');
  assert.equal(remote.completed,true);
  assert.deepEqual(remote.documents.map(d=>d.type),['pod','rate_confirmation','invoice']);
  assert.deepEqual(projectMyLoad({...source,accountId:''}),[]);
  assert.deepEqual(projectMyLoad({...source,status:'unavailable'}),[]);
});

test('a matching original links the folders, preserves native records, and supplies one downloadable fallback',()=>{
  const before=structuredClone(local);
  const [joined]=linkFolders([local],[remote]);
  assert.equal(joined.documents.length,3);
  assert.equal(joined.documents[0].myLoadOriginal.document.id,'a');
  assert.equal(joined.documents[0].id,'file');
  assert.equal(joined.source.status,'booked');
  assert.equal(joined.myLoadId,'one');
  assert.deepEqual(local,before);
  assert.deepEqual(linkFiles(joined.documents,remote.documents),joined.documents);
});

test('ambiguous, reused or changed references are kept separate, explicit links take priority',()=>{
  const sameNumber={...local,documents:[]};
  assert.equal(linkFolders([sameNumber],[remote]).length,2);
  assert.equal(linkFolders([local],[remote,{...remote,myLoadId:'two'}]).length,3);
  assert.equal(linkFolders([{...local,reference:'7'}],[remote]).length,2);
  assert.equal(linkFolders([{...sameNumber,source:{myLoadSourceId:'one'}}],[remote]).length,1);
  assert.equal(linkFolders([{...local,source:{myLoadSourceId:'two'}}],[remote]).length,2);
  assert.equal(linkFiles(local.documents,[{...remote.documents[0],loadNo:'008'}]).length,2);
});

test('a multi-month load appears once in both months, with no changes to financial or log records',()=>{
  for(const month of ['2026-11','2026-12','2027-01']){
    const model={start:month+'-01',end:month+'-31',files:[],loads:[],totalFuel:100,logs:[],settlements:[]};
    const out=linkMonth(model,[remote],[]);
    assert.equal(out.loads.length,month==='2027-01'?0:1);
    assert.equal(out.files.length,month==='2027-01'?0:3);
    assert.equal(out.logs,model.logs);assert.equal(out.settlements,model.settlements);assert.equal(out.totalFuel,100);
    assert.deepEqual(model.files,[]);
  }
});
test('POD cannot fill the pickup BOL slot, and multiple PODs stay accessible',()=>{
  const one=remote.documents[0],two={...one,id:'another',sha256:'b'.repeat(64)};
  const rows=linkedChecklist({...remote,documents:[one,two]},['bol','pod'].map(kind=>({kind,due:true,sources:[{doc:one}]})));
  assert.equal(rows[0].status,'missing');
  assert.equal(rows[1].files.length,2);
});

test('a non-current version remains viewable with a review label and cannot satisfy a current checklist',()=>{
  const old={...remote.documents[0],myLoadInactive:true};
  const [row]=linkedChecklist({...remote,documents:[old]},[{kind:'pod',sources:[{doc:old}]}]);
  assert.equal(row.status,'review');
  assert.match(row.detail,/Not marked current/);
  assert.equal(row.sources[0].doc,old);
});
test('native checklist retains its page range with the matched fallback and does not mutate the vault',()=>{
  const [joined]=linkFolders([local],[remote]);
  const [row]=linkedChecklist(joined,[{kind:'pod',sources:[{doc:local.documents[0],pages:[2]}]}]);
  assert.equal(row.sources.length,1);
  assert.deepEqual(row.sources[0].pages,[2]);
  assert.equal(row.sources[0].doc.myLoadOriginal.document.id,'a');
  assert.equal(local.documents[0].myLoadOriginal,undefined);
});
