import {test} from 'node:test';
import assert from 'node:assert/strict';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';

const load = {load_type:'FREIGHT', status:'assigned', billing_channel:'FIRSTLINE_FACTORED'};
const pickup = {kind:'pickup', key:'pickup', number:1, arrivedAt:'2026-12-01T12:00:00Z'};
const first = {kind:'delivery', key:'first', number:1};
const second = {kind:'delivery', key:'second', number:2};
const receipt = '2026-12-02T20:00:00Z';

test('a completed delivery closes the card and reports the actual missing items', () => {
  const progress = driverLoadProgress(load, [pickup, {...first, doneAt:receipt}]);
  assert.ok(progress.finished);
  assert.equal(progress.finishedAt, Date.parse(receipt));
  assert.deepEqual(progress.issues, ['Pickup completion missing', 'POD missing']);
  assert.deepEqual([...progress.issueStopKeys], ['pickup', 'first']);
});

test('a legacy receipt closes one delivery without requiring another POD', () => {
  for (const [fields, review] of [[{pod_received_at:receipt}, {}], [{final_pod_id:'final'}, {}], [{}, {received:true}]]) {
    const result = driverLoadProgress({...load, ...fields}, [pickup, first], review);
    assert.ok(result.finished);
    assert.deepEqual(result.issues, ['Pickup completion missing']);
  }
  const corrected = driverLoadProgress({...load, pod_received_at:receipt}, [pickup, first], {rejected:true});
  assert.deepEqual(corrected.issues, ['Pickup completion missing', 'POD correction needed']);
});

test('partial multi-drop freight and unknown routes stay active even with a load-wide POD', () => {
  const data = {...load, pod_received_at:receipt, final_pod_id:'final'};
  const drop = {...first, pods:[{attachedAt:receipt}]};
  for (const stops of [null, [], [pickup], [pickup, drop, second], [drop, pickup]]) {
    assert.equal(driverLoadProgress(data, stops, {received:true}).finished, false);
  }
  assert.equal(driverLoadProgress(load, [pickup, {...first, arrivedAt:receipt}]).finished, false);
});

test('delivery week survives later pickup confirmations and replacement PODs', () => {
  const later = '2026-12-09T10:00:00Z';
  const stops = [
    {...pickup, doneAt:later}, {...first, doneAt:receipt},
    {...second, pods:[{attachedAt:receipt, rejected:true}, {attachedAt:later}]},
  ];
  const result = driverLoadProgress(load, stops);
  assert.ok(result.finished);
  assert.equal(result.finishedAt, Date.parse(receipt));
  assert.deepEqual(result.issues, ['Delivery 1: POD missing']);
  assert.deepEqual(driverLoadProgress({...load, billing_channel:'AMAZON_DIRECT'}, stops).issues, []);
});
