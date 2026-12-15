import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewActions,validDailyReview} from '../../lib/narta-ai/daily-review.js';

function sample(){
  return {
    day:'2026-11-01',capturedAt:'2026-11-02T06:10:00Z',accountedCalls:2,pendingCalls:0,
    estimatedMicros:124,opened:3,recovered:2,systemRecoveries:1,tasksAdded:0,tasksConfirmed:0,
    patternsReviewed:1,receiptsApplied:0,frequent:[{label:'Missing pickup document',count:2}],
    snapshot:{scanAt:'2026-11-02T06:05:00Z',loads:4,checks:16,limited:false,
      failedPdfs:0,retryingPdfs:0,reviewMail:0,reviewInvoices:0,openHealth:0,openOperations:0,uncheckedOperations:0}
  };
}

test('daily review keeps AI usage, driver work and routine scans independent',()=>{
  const today=sample();
  assert.equal(validDailyReview({today,yesterday:null}),true);
  assert.deepEqual(reviewActions(today),[]);
  assert.equal(validDailyReview({today,yesterday:{...today,day:'2026-10-31'}}),true);
  assert.equal(validDailyReview({today,yesterday:{...today,day:'2026-10-30'}}),false);
  assert.equal(validDailyReview({today,yesterday:today}),false);
});
test('invalid costs, repeated rules and missing evidence do not display a clean report',()=>{
  for(const delta of [{estimatedMicros:-1},{pendingCalls:null},{day:'2026-02-29'},{opened:'0'},
    {frequent:[{count:1,label:'single'}]},{snapshot:{}},{capturedAt:'unknown'}])
    assert.equal(validDailyReview({today:{...sample(),...delta},yesterday:null}),false);
});
test('overlapping queues lead to separate actions and no automatic resend',()=>{
  const today=sample();
  Object.assign(today.snapshot,{failedPdfs:1,retryingPdfs:2,reviewMail:1,reviewInvoices:1,openHealth:2,limited:true});
  today.pendingCalls=1;
  const actions=reviewActions(today);
  assert.equal(actions.length,7);
  for(const pattern of [/failed \(1\)/,/retry \(2\)/,/Verify sent mail/,/packet and receipt/,/System health/,/partial coverage/,/unresolved usage/])
    assert.ok(actions.some(x=>pattern.test(x)));
});
test('missing or stale scans warn the owner, including before the first scan',()=>{
  const today=sample();
  today.snapshot.scanAt='2026-11-02T05:20:00Z';
  assert.match(reviewActions(today)[0],/refresh/);
  Object.assign(today.snapshot,{scanAt:null,checks:null,loads:null,limited:null});
  assert.equal(validDailyReview({today,yesterday:null}),true);
  assert.match(reviewActions(today)[0],/refresh/);
});
test('an uneventful day can still have open alerts and older unverified cases',()=>{
  const today={...sample(),opened:0,recovered:0,frequent:[]};
  Object.assign(today.snapshot,{openOperations:3,uncheckedOperations:2});
  assert.equal(validDailyReview({today,yesterday:null}),true);
  const actions=reviewActions(today);
  assert.equal(actions.length,2);
  assert.match(actions[0],/Open alerts at the last scan \(3\)/);
  assert.match(actions[1],/without fresh evidence \(2\)/);
  delete today.snapshot.openOperations;
  assert.equal(validDailyReview({today,yesterday:null}),false);
});
