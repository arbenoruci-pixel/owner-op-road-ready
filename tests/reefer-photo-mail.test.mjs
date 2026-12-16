import test from 'node:test';
import assert from 'node:assert/strict';
import {photoMailState} from '../app/operator/reeferPhotoMail.js';

const doc={id:'phone-id',localId:'phone-id',serverId:'uploaded',sha256:'abc'};
const receipt={documentId:'uploaded',recipient:'broker@example.test',sha256:'abc',status:'submitted'};

test('a local file or saved upload is not evidence of a broker email',()=>{
  for(const fields of [{pendingSync:true},{localOnly:true},{serverId:null}]){
    assert.equal(photoMailState({...doc,...fields},[receipt]).state,'local');
  }
  assert.equal(photoMailState(doc).state,'checking');
  for(const rows of [null,[],[null],[receipt,receipt],[{...receipt,documentId:doc.id}],
      [{...receipt,sha256:'wrong'}],[{...receipt,status:'unknown'}]]) {
    assert.equal(photoMailState(doc,rows).state,'unknown');
  }
});

test('match a single status by server ID and digest, independently for each image',()=>{
  const other={id:'other',sha256:'xyz'};
  const rows=[receipt,{documentId:'other',sha256:other.sha256,status:'queued'}];
  assert.deepEqual(photoMailState(doc,rows),{state:'submitted',recipient:receipt.recipient,label:'✓ Email submitted'});
  assert.equal(photoMailState(other,rows).state,'queued');
  assert.equal(photoMailState({id:receipt.documentId},[receipt]).state,'submitted');
  for(const status of ['queued','sending','review','failed']){
    const result=photoMailState(doc,[{...receipt,status}]);
    assert.equal(result.state,status);
    assert.doesNotMatch(result.label,/submitted|delivered/i);
  }
});
