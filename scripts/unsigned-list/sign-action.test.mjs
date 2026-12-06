import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewUnsignedSelection} from './sign-action.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

function fixture() {
  const state = {view:'unsigned', driverSignature:{dataUrl:'test'}, eventsByDay:{example:[]}};
  const device = {active:true, uid:'owner', sid:'session', generation:2, receive:false};
  let current = state, lease = device, clock = 'Chicago|2026-08-01', visible = true;
  const controller = new AbortController();
  const result = {environment:clock, blockMessage:'', confirmMessage:'Review before signing this log'};
  const log = [], args = {
    state, days:['2026-07-30'], batch:false, signal:controller.signal, currentBook:() => current,
    currentDevice:() => lease, verifyDevice:async () => {log.push('verify'); return lease;},
    interactive:() => visible, environment:() => clock,
    prepare:async (book, days, options) => {
      assert.equal(book, state);
      assert.deepEqual(days, args.days);
      assert.equal(options.signal, controller.signal);
      assert.equal(options.batch, args.batch);
      return result;
    },
    confirm:text => {log.push(text); return true;}, alert:text => log.push(text),
    commit:valid => {assert.equal(valid(), true);log.push('commit');},
  };
  return {args, result, log, controller, state, device,
    staleState:() => {current = {...state};}, staleLease:() => {lease = {...device, generation:3};},
    midnight:() => {clock = 'Chicago|2026-08-02';}, hide:() => {visible = false;}};
}

test('only the confirmed current single or batch request can call its existing writer', async () => {
  for (const batch of [true, false]) {
    const {args, result, log} = fixture();
    args.batch = batch;
    if (batch) args.days = [...args.days, '2026-07-31'];
    await reviewUnsignedSelection(args);
    assert.deepEqual(log, ['verify', result.confirmMessage, 'verify', 'commit']);
  }
});
test('a blocked day displays its exact message and a dismissed confirmation makes no change', async () => {
  const blocked = fixture();
  blocked.result.blockMessage = 'Cannot sign this log yet.';
  await reviewUnsignedSelection(blocked.args);
  assert.deepEqual(blocked.log, ['verify', 'Cannot sign this log yet.']);
  const cancelled = fixture();
  cancelled.args.confirm = () => false;
  await reviewUnsignedSelection(cancelled.args);
  assert.deepEqual(cancelled.log, ['verify']);
});
test('worker completion from an abandoned request never displays a prompt or saves a signature', async () => {
  for (const change of ['staleState', 'staleLease', 'midnight', 'hide', 'abort']) {
    const f = fixture(), job = deferred();
    f.args.prepare = () => job.promise;
    const run = reviewUnsignedSelection(f.args);
    if (change === 'abort') f.controller.abort(); else f[change]();
    job.resolve(f.result);
    await assert.rejects(run, /changed/);
    assert.deepEqual(f.log, []);
  }
});
test('stored device loss or a state change after the driver confirms prevents commit', async () => {
  const f = fixture();
  let verifications = 0;
  f.args.verifyDevice = async () => ++verifications === 1 ? f.device : {...f.device, active:false};
  await assert.rejects(reviewUnsignedSelection(f.args), /changed/);
  assert.deepEqual(f.log, [f.result.confirmMessage]);
  const g = fixture();
  g.args.confirm = () => {g.staleState(); return true;};
  await assert.rejects(reviewUnsignedSelection(g.args), /changed/);
  assert.deepEqual(g.log, ['verify']);
});
test('the commit guard sees changes after dispatch but before React accepts an update', async () => {
  const f = fixture();
  let permitted;
  f.args.commit = valid => { f.staleState(); permitted = valid(); };
  await reviewUnsignedSelection(f.args);
  assert.equal(permitted, false);
});
test('a long, unchanged historical review can complete after the observation minute', async () => {
  const f = fixture();
  f.result.observedAt = new Date('2026-08-01T12:00:00Z').valueOf();
  f.result.confirmMessage = '';
  await reviewUnsignedSelection(f.args);
  assert.deepEqual(f.log, ['verify', 'commit']);
});
test('worker errors offer an explicit local review for single and batch, never a signature', async () => {
  for (const batch of [false, true]) {
    const f = fixture();
    Object.assign(f.args, {batch, offerLocalReview:true, prepare:async () => {throw Error('Worker failed');}});
    const result = await reviewUnsignedSelection(f.args);
    assert.deepEqual(f.log, []);
    assert.equal(result.retryHere(), true);
    f.staleLease();
    assert.equal(result.retryHere(), false);
  }
});
test('local fallback executes the same blockers and cannot recover from an invalid device', async () => {
  const f = fixture();
  f.result.blockMessage = 'Cannot sign this log yet.';
  await reviewUnsignedSelection({...f.args, offerLocalReview:false});
  assert.deepEqual(f.log, ['verify', 'Cannot sign this log yet.']);
  const g = fixture();
  g.args.verifyDevice = async () => null;
  await assert.rejects(reviewUnsignedSelection({...g.args, offerLocalReview:true}), /changed/);
  assert.deepEqual(g.log, []);
});
