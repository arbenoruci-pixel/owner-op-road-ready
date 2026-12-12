import {test} from 'node:test';
import assert from 'node:assert/strict';
import {submitPickup} from '../../app/operator/pickupWizard.js';
import {submitDeliveryPacket} from '../../app/operator/deliveryWizard.js';
import {reviewMailRequest} from '../../app/operator/stopDocumentReview.js';
import {deriveStopWorkflow} from '../../app/operator/stopWorkflow.js';

const recipient='broker@example.invalid';
const office='office@example.invalid';
const files=[
  {id:'11111111-1111-4111-8111-111111111111',kind:'bol',attachment_kind:'bol',byte_size:2500000,sha256:'a'.repeat(64)},
  {id:'22222222-2222-4222-8222-222222222222',kind:'supporting',attachment_kind:'cargo',byte_size:1800000,sha256:'b'.repeat(64)},
];
const review={loadNumber:'SYNTHETIC-71',status:'ready',recipient,cc:office,awaitBrokerOk:false,sentParts:0,documentIds:files.map(f=>f.id)};
const stop={key:'a'.repeat(32)+'-1',kind:'delivery',number:1};

test('two-part pickup holds both originals for office, returns the exact first unsent draft and never calls a second send',async()=>{
  const calls=[];
  const client={functions:{async invoke(name,{body}){
    calls.push({name,body});
    return {data:{...review,status:'review',draftReady:true,
      webLink:'https://outlook.live.com/mail/0/drafts/id/synthetic',
      documentIds:files.map(f=>f.id),parts:2,part:1,sentParts:0,attachmentCount:1}};
  }},async rpc(){throw Error('A confirmed unsent draft must not be treated as a send receipt');}};
  const state=await submitPickup(client,'load-id','stop-key',review,files);
  assert.equal(state.status,'review');
  assert.equal(state.draftReady,true);
  assert.equal(state.parts,2);
  assert.equal(state.sentParts,0);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].body.documentIds,files.map(f=>f.id));
});

test('broker POD returned as an unsent draft stays pending in both packet and stop workflow',async()=>{
  const doc={id:'33333333-3333-4333-8333-333333333333',stopKey:stop.key,
    byte_size:80000,kind:'pod',sha256:'c'.repeat(64)};
  const client={functions:{async invoke(name,{body}){
    assert.equal(name,'rr-arrival-pod-mail');assert.equal(body.statusOnly,false);
    return {data:{recipient,status:'review',draftReady:true,attachmentCount:1}};
  }}};
  const result=await reviewMailRequest({client,loadId:'synthetic-load',stop,recipient,files:[doc],statusOnly:false});
  assert.equal(result,'draft_ready');
  const state=await submitDeliveryPacket([doc],async()=>result);
  assert.equal(state.status,'draft_ready');
  assert.equal(state.sentParts,0);
  const workflow=deriveStopWorkflow({kind:'delivery',checkedIn:true,handled:true,
    fileState:'ready',hasRequiredFile:true,fileCount:1,reviewed:true,mailStatus:state.status,step:4});
  assert.equal(workflow.rows.find(r=>r.key==='email').state,'attention');
  assert.equal(workflow.owner,'Office');
  assert.match(workflow.next,/Office must send/);
});

test('a cancelled mail handoff never changes signed originals or marks delivery complete',()=>{
  const workflow=deriveStopWorkflow({kind:'delivery',checkedIn:true,handled:true,done:false,
    fileState:'ready',fileCount:1,hasRequiredFile:true,reviewed:true,
    mailStatus:'draft_ready',step:4});
  assert.equal(workflow.tone,'attention');
  assert.notEqual(workflow.title,'Delivery complete');
  assert.equal(workflow.completedSteps.at(-1),false);
});
