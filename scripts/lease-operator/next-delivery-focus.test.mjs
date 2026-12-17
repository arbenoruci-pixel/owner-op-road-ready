import test from 'node:test';
import assert from 'node:assert/strict';
import {nextAfterCompletedDelivery,stopStillOpen} from '../../app/operator/stopGuide.js';

test('show the next receiver after a later delivery is complete without closing earlier paperwork',()=>{
  const first={kind:'delivery',arrivedAt:'2026-12-17T00:56:00Z',terminalWorkflow:true};
  const second={kind:'delivery',arrivedAt:'2026-12-17T05:00:00Z',doneAt:'2026-12-17T19:37:16Z'};
  const next={kind:'delivery'};
  const focus=stops=>nextAfterCompletedDelivery(stops,stops.filter(s=>stopStillOpen(s,stops,'assigned')),s=>s.arrivedAt);
  assert.equal(focus([first,second,next]),next);
  assert.equal(first.doneAt,undefined);
  assert.equal(next.arrivedAt,undefined);
  assert.equal(focus([first,second]),null);
  assert.equal(focus([first,{...second,doneAt:null},next]),null);
  assert.equal(focus([{...first,kind:'pickup'},second,next]),null);
  assert.equal(focus([{...first,finishPending:true},second,next]),null);
  assert.equal(focus([{...first,arrivedAt:'2026-12-17T20:00:00Z'},second,next]),null);
  assert.equal(focus([first,second,{...next,arrivedAt:'2026-12-17T20:15:00Z'}]),null);
});
