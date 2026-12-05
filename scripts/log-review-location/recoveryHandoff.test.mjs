import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyRecoveryHandoff} from './recoveryHandoff.js';

test('enters after the pending original snapshot is durably readable', async () => {
  const original = {eventsByDay: {example: [{status:'ON',startMin:3,endMin:9}]}};
  let durable;
  assert.equal(await verifyRecoveryHandoff({
    currentState: () => original,
    flush: async () => {durable = structuredClone(original);},
    readSaved: async () => durable,
    equal: (a,b) => JSON.stringify(a) === JSON.stringify(b),
  }), true);
});
test('failed writes, missing storage and an editor that closes during the read stay on the original page', async () => {
  for (const mode of ['failed','unavailable','closed']) {
    const live = {version:3}, earlier = {version:1};
    let open = true;
    const check = await verifyRecoveryHandoff({
      currentState: () => open ? live : null, flush: async () => {},
      readSaved: async () => {
        if(mode === 'closed') open = false;
        return mode === 'unavailable' ? null : earlier;
      },
      equal: (a,b) => a.version === b.version,
    });
    assert.equal(check,false);
    assert.equal(earlier.version,1);
    assert.equal(live.version,3);
  }
});
test('checks the current committed state after awaiting, including a later save', async () => {
  let live = 1, durable = 1, reads = 0;
  assert.equal(await verifyRecoveryHandoff({
    currentState: () => live,
    flush: async () => {durable = live;},
    readSaved: async () => { if (++reads===1) live=2; return durable; },
    equal: Object.is,
  }),true);
  assert.equal(reads,2);
});
