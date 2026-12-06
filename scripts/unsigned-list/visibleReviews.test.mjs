import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleReviews } from './visibleReviews.js';

function fixture() {
  let notify, next = 0;
  const timers = new Map(), rows = new Set();
  const watch = visibleReviews({
    IntersectionObserver:class {
      constructor(update) { notify = update; }
      observe(row) { rows.add(row); }
      unobserve(row) { rows.delete(row); }
      disconnect() { rows.clear(); }
    },
    setTimeout(fn) { timers.set(++next, fn); return next; },
    clearTimeout(id) { timers.delete(id); },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return {
    watch, rows, flush,
    viewport(row, isIntersecting) { notify([{target:row, isIntersecting}]); },
    async turn() {
      const task = timers.entries().next().value;
      if (task) { timers.delete(task[0]); task[1](); }
      await flush();
    },
  };
}

test('opening a long queue starts only visible reviews, one at a time', async () => {
  const f = fixture(), started = [];
  let finish;
  const cleanups = Array.from({length:300}, (_, i) => f.watch(String(i), async () => {
    started.push(i);
    if (i === 6) await new Promise(resolve => { finish = resolve; });
  }));
  await f.turn();
  assert.deepEqual(started, []);
  f.viewport('6', true); f.viewport('7', true); f.viewport('8', true);
  await f.turn(); await f.turn();
  assert.deepEqual(started, [6]);
  f.viewport('7', false); f.viewport('6', true);
  finish(); await f.flush(); await f.turn(); await f.turn();
  assert.deepEqual(started, [6, 8]);
  for (const stop of cleanups) stop();
  assert.equal(f.rows.size, 0);
});

test('scrolling and snapshot replacement abort old work, and late completion cannot remove the replacement',async () => {
  const f = fixture(), signals = [];
  const finish = [];
  const check = async signal => { signals.push(signal); await new Promise(ok => finish.push(ok)); };
  const original = f.watch('row', check);
  f.viewport('row', true); await f.turn();
  f.viewport('row', false);
  assert.equal(signals[0].aborted, true);
  f.viewport('row', true); await f.turn();
  assert.equal(signals[1].aborted, false);
  original();
  assert.equal(signals[1].aborted, true);
  const refreshed = f.watch('row', check);
  f.viewport('row', true); await f.turn();
  finish[0](); finish[1](); await f.flush();
  assert.equal(signals[2].aborted, false);
  assert.equal(f.rows.has('row'), true);
  refreshed(); finish[2](); await f.flush();
  assert.equal(signals[2].aborted, true);
  assert.equal(f.rows.size, 0);
});

test('the optimized dates keep the established locale, including leap days and invalid input', async () => {
  const {unsignedDayTitle} = await import('./unsignedDayTitle.js');
  const {dayDisplayTitle} = await import('../../source/src/modules/logbook/signing.js');
  for (const day of ['2020-02-29', '2025-01-01', '2025-07-04', '2026-11-01', '2026-12-31', 'invalid-day']) {
    assert.equal(unsignedDayTitle(day), dayDisplayTitle(day));
  }
});
