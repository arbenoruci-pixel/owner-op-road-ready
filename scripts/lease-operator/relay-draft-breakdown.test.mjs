import test from 'node:test';
import assert from 'node:assert/strict';
import {relayDraftBreakdown} from '../../app/operator/relayDraftBreakdown.js';

const text = ['Amazon Relay settlement','Net payable to Example','$620.00',
  'Gross invoice','$1,000.00','Narta fee (8%)','-$80.00','Weekly insurance (Dec 3)','-$300.00','ELD','$0.00',
  'Amazon Relay invoice ABC123'];
const items = words => words.map(str => ({str}));
const period = {invoiceId:'abc123',grossCents:100000,netCents:62000};

test('reads the stored, reconciled amounts including a documented zero', () => {
  const result = {gross:100000,fee:-8000,feeLabel:'Narta fee (8%)',insurance:-30000,eld:0,net:62000};
  assert.deepEqual(relayDraftBreakdown(items(text),period),result);
  assert.deepEqual(relayDraftBreakdown(items(text),{invoiceId:'abc123'}),result);
});
test('skips mismatched invoices, inconsistent totals and unsupported layouts', () => {
  for (const changed of [{invoiceId:'abc'},{netCents:62100},{grossCents:0}])
    assert.equal(relayDraftBreakdown(items(text),{...period,...changed}),null);
  for (const changed of [text.filter(x=>x!=='ELD'),text.map(x=>x==='-$80.00'?'-$81.00':x),
    [...text,'Gross invoice'],text.map(x=>x==='$0.00'?'not known':x)])
    assert.equal(relayDraftBreakdown(items(changed),period),null);
});
test('counts a separately labeled duplicate payment recovery exactly once', () => {
  const lines = [...text];
  lines[2] = '$0.00';
  lines.splice(-1,0,'Duplicate payment recovery','-$620.00');
  const zero = {...period,netCents:0};
  assert.equal(relayDraftBreakdown(items(lines),zero).recovery,-62000);
  for (const changed of [...['$620.00', '-$619.99', ''].map(amount => lines.map(x => x === '-$620.00' ? amount : x)),
    [...lines,'Duplicate payment recovery','-$620.00']]) {
    assert.equal(relayDraftBreakdown(items(changed),zero),null);
  }
});
