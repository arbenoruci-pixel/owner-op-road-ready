import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewedDriverSteps} from '../../app/operator/step3Actions.js';

test('a review with only legacy instructions keeps the original shape', () => {
  const form = new FormData();
  form.set('steps', 'Use gate 2');
  assert.deepEqual(reviewedDriverSteps(form), [{title: 'Reviewed dispatch instructions', detail: 'Use gate 2'}]);
});

test('broker notice deadlines are optional and specific to pickup or delivery', () => {
  const form = new FormData();
  form.set('pickupDetentionNoticeMinutes', '90');
  form.set('deliveryDetentionNoticeMinutes', '0');
  const stops = reviewedDriverSteps(form).slice(1);
  assert.deepEqual(stops.map(({appliesTo, detentionNoticeMinutes}) => [appliesTo, detentionNoticeMinutes]), [['pickup', 90], ['delivery', 0]]);
  form.set('deliveryDetentionNoticeMinutes', '-5');
  assert.throws(() => reviewedDriverSteps(form), /notice deadline/);
});

test('the driver receives only the contacts and phase instructions dispatch entered', () => {
  const form = new FormData();
  form.set('steps', 'Carry reference');
  form.set('deliveryInstructions', '  Call before entering  ');
  form.set('brokerEmail', 'dispatch@example.test');
  assert.deepEqual(reviewedDriverSteps(form).slice(1), [
    {title: 'Delivery instructions', detail: 'Call before entering', appliesTo: 'delivery'},
    {title: 'Broker contact', detail: 'dispatch@example.test', brokerEmail: 'dispatch@example.test'},
  ]);
});
