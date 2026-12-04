import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementInbox} from '../../app/operator/payInbox.js';

const period = {report:{id:'source'},draft:{id:'draft'},invoiceId:'first',periodStart:'2026-11-22',
  periodEnd:'2026-11-28',grossCents:20000,netCents:12000};

test('week inbox uses the covered dates, opens one row per week and tracks revised originals', () => {
  const older = {...period,invoiceId:'older',periodStart:'2026-11-15',periodEnd:'2026-11-21'};
  const [recent, previous] = settlementInbox([older,period],[]);
  assert.deepEqual([recent.key,previous.key],['2026-11-23','2026-11-16']);
  assert.equal(recent.amount,12000);
  assert.equal(recent.status,'Draft');
  assert.notEqual(recent.version,settlementInbox([{...period,draft:{id:'revised'}}],[])[0].version);
  const second = {...period,invoiceId:'second',report:{id:'second-doc'}};
  const [multiple] = settlementInbox([period,second],[]);
  assert.equal(multiple.periods.length,2);
  assert.equal(multiple.amount,undefined);
  assert.equal(multiple.version,settlementInbox([second,period],[])[0].version);
});

test('undated original stays available without an invented date or payout', () => {
  const original = {...period,periodEnd:null,periodStart:null,report:{id:'old',title:'Archived report'},draft:null,netCents:null};
  const rows = settlementInbox([original,period],[]);
  assert.equal(rows[1].date,'Archived report');
  assert.equal(rows[1].amount,null);
  assert.equal(rows[1].status,'');
});
