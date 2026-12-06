import test from 'node:test';
import assert from 'node:assert/strict';
import {relayPayPeriods, relayReportsForWeek} from '../../app/operator/relayPayPeriod.js';

const original = {id:'original',slot_key:'relay.statement.invoice-a',issued_on:'2026-12-01',title:'Nov 22–Nov 28, 2026 · $3,400.30 gross · $2,811.20 net after insurance'};
const corrected = {id:'correction',slot_key:'settlement.2026-11-28.invoice-a',title:'Corrected draft | Nov 22–28, 2026 · $2,801.10 after insurance',revision:2};
test('uses explicit coverage across the publication week and prefers only the matching current corrected draft',() => {
  const docs = [original,{...corrected,id:'other',slot_key:'settlement.2026-11-28.invoice-ab',revision:10},
    {...corrected,id:'initial',title:'Draft settlement | Nov 22–28, 2026',revision:1},corrected,
    {...corrected,id:'obsolete',revision:3,is_current:false}];
  const periods = relayPayPeriods(docs);
  assert.deepEqual(relayReportsForWeek(periods,'2026-11-30'),[]);
  assert.deepEqual(relayReportsForWeek(periods,'2026-11-16'),[]);
  assert.deepEqual(relayReportsForWeek(periods,'2026-11-23'),[{report:original,draft:corrected,
    invoiceId:'invoice-a',periodStart:'2026-11-22',periodEnd:'2026-11-28',grossCents:340030,netCents:280110}]);
});
test('unlabeled, malformed, conflicting and missing values stay unknown, including an undated archive original',() => {
  const [report]=relayPayPeriods([{...original,title:'Nov 22–28, 2026 · $1,00.00 gross · $875.40 · $99.00 net · $12.00 net'}]);
  assert.equal(report.grossCents,null);
  assert.equal(report.netCents,null);
  const [conflict]=relayPayPeriods([original,{...corrected,title:corrected.title+' · $2,802.10 net'}]);
  assert.equal(conflict.netCents,null);
  const [unknown]=relayPayPeriods([{...original,title:'Uploaded Dec 1, 2026 · $25.00 gross'}]);
  assert.equal(unknown.grossCents,2500);
  assert.equal(unknown.periodEnd,null);
  assert.deepEqual(relayReportsForWeek([unknown],'2026-11-30'),[]);
});
test('matches an explicit cross-year range, keeps zero and refuses an impossible date or conflicting draft period',() => {
  const [cross,bad] = relayPayPeriods([{...original,title:'Dec 27, 2026–Jan 2, 2027 · $0.00 net'},
    {...original,id:'bad',slot_key:'relay.statement.invoice-b',title:'Nov 30–Nov 31, 2026'},corrected]);
  assert.equal(cross.draft,null);
  assert.equal(cross.netCents,0);
  assert.equal(bad.periodEnd,null);
  assert.deepEqual(relayReportsForWeek([cross,bad],'2026-12-28'),[cross]);
});

test('a shared freight office draft cannot be attached to a Relay invoice', () => {
  const [period] = relayPayPeriods([
    {id:'relay',slot_key:'relay.statement.freight-office',title:'Nov 30, 2026 – Dec 6, 2026 | $100.00 net'},
    {id:'shared',slot_key:'settlement.2026-11-30.freight-office',title:'Draft | Nov 30, 2026 – Dec 6, 2026 | $200.00 net'},
  ]);
  assert.equal(period.draft,null);
  assert.equal(period.netCents,10000);
});
