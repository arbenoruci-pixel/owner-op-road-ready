import test from 'node:test';
import assert from 'node:assert/strict';
import {ownPayWeeks} from '../../app/operator/ownPayWeeks.js';

const week = {week_start:'2026-11-23',gross_cents:'100000',expense_cents:'20000',margin_cents:'80000',has_recorded_amounts:true};
const relay = {report:{id:'report',title:'Nov 22–28'},draft:{id:'draft'},invoiceId:'test',periodStart:'2026-11-22',
  periodEnd:'2026-11-28',grossCents:100000,netCents:70000};

test('shows recorded owner margin and keeps work-only weeks independent of verified totals', () => {
  const unpaidActivity = {...week,week_start:'2026-11-30',has_recorded_amounts:false,margin_cents:'0'};
  const [current,prior] = ownPayWeeks([week,unpaidActivity],[]);
  assert.equal(current.key,unpaidActivity.week_start);
  assert.equal(current.amount,null);
  assert.equal(prior.amount,'80000');
  assert.equal(prior.source,'Own truck');
  assert.equal(prior.status,'Recorded margin');
  assert.notEqual(ownPayWeeks([{...week,expense_cents:'30000',margin_cents:'70000'}],[])[0].version,prior.version);
});

test('merges owner activity and Relay without double-counting and preserves older/undated originals', () => {
  const undated = {...relay,report:{id:'old',title:'Archived'},invoiceId:'old',periodStart:null,periodEnd:null};
  const [mixed,old] = ownPayWeeks([week],[relay,undated]);
  assert.equal(mixed.key,'2026-11-23');
  assert.equal(mixed.amount,null);
  assert.equal(mixed.periods[0],relay);
  assert.equal(mixed.activity,week);
  assert.equal(old.key,'report-old');
  assert.equal(ownPayWeeks([],[relay])[0].amount,70000);
});

test('private owner statement opens directly alongside a separately recorded truck margin', () => {
  const file = {id:'owner-original',title:'Owner statement | Nov 22–28, 2026 · $700.00 net', slot_key:'settlement.2026-11-28.owner'};
  const [row] = ownPayWeeks([week],[],[file]);
  assert.deepEqual(row.openDocument,{walletId:'owner-original'});
  assert.equal(row.amount,70000);
  assert.equal(row.activity.margin_cents, '80000');
});
