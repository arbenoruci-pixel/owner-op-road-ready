import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveStopWorkflow} from '../../app/operator/stopWorkflow.js';

const ready={kind:'pickup',checkedIn:'2026-12-11T10:00:00Z',handled:'2026-12-11T11:00:00Z',fileState:'ready',fileCount:4,hasRequiredFile:true,mailStatus:'accepted',reviewed:true,step:4};
test('visiting Finish never verifies missing documents or physical handling',()=>{
  const value=deriveStopWorkflow({step:4,fileState:'ready',mailStatus:'ready'});
  assert.deepEqual(value.completedSteps,[false,false,false,false]);
  assert.equal(value.next,'Confirm check-in');
});
test('accepted email requires a distinct completion and role-appropriate action',()=>{
  const driver=deriveStopWorkflow(ready),office=deriveStopWorkflow({...ready,office:true});
  assert.equal(driver.next,'Finish pickup');assert.equal(office.next,'Confirm pickup for driver');
  assert.equal(driver.completedSteps[3],false);
  assert.equal(deriveStopWorkflow({...ready,done:true}).completedSteps[3],true);
});
test('broker release, unknown send, file recovery and late extra files remain explicit',()=>{
  assert.equal(deriveStopWorkflow({...ready,needsClearance:true}).title,'Waiting for broker release');
  assert.equal(deriveStopWorkflow({...ready,mailStatus:'unknown'}).next,'Check email status');
  assert.equal(deriveStopWorkflow({...ready,pendingFiles:2}).completedSteps[1],false);
  assert.match(deriveStopWorkflow({...ready,pendingFiles:2}).next,/uploads/);
  assert.equal(deriveStopWorkflow({...ready,unsentExtras:1}).owner,'Office');
});
test('delivery uses the same evidence without inventing provider receipt for a manual claim',()=>{
  const state=deriveStopWorkflow({...ready,kind:'delivery',mailStatus:'manual'});
  assert.equal(state.next,'Finish delivery');
  assert.equal(state.rows.find(row=>row.key==='email').label,'Email marked sent by driver');
  assert.match(deriveStopWorkflow({...ready,kind:'delivery',mailStatus:'ready'}).next,/Send POD/);
});

test('a durable reviewed email allows local completion while provider acceptance remains pending',()=>{
  const state=deriveStopWorkflow({...ready,mailStatus:'queued'});
  assert.equal(state.next,'Finish pickup');assert.equal(state.completedSteps[3],false);
  const email=state.rows.find(row=>row.key==='email');
  assert.equal(email.state,'pending');assert.match(email.label,/Submission pending/);assert.doesNotMatch(email.label,/accepted/i);
  assert.equal(deriveStopWorkflow({...ready,mailStatus:'queued',needsClearance:true}).title,'Waiting for broker release');
  const done=deriveStopWorkflow({...ready,kind:'delivery',mailStatus:'queued',done:true});
  assert.equal(done.completedSteps[3],true);assert.match(done.detail,/updates automatically/);
});
