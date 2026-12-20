import test from 'node:test';
import assert from 'node:assert/strict';
import {officeStatement, paidStatementLabels} from '../../app/operator/statementHistory.js';

const operator = 'driver-1';
const scope = {operator_id:operator, week_start:'2024-12-02'};
const original = Object.freeze({
  id:'pdf', operator_id:operator, is_current:true, is_ready:true, mime_type:'application/pdf',
  category:'other', slot_key:'settlement.2024-12-02.freight-office',
  title:'Closed early | Dec 2 - Dec 8, 2024 | $1,234.50 net | Unpaid',
});
const total = Object.freeze({
  ...scope, settlement_id:'s1', status:'paid', net_cents:'123450', verified_net_cents:'123450',
  estimated_net_cents:'123450', negative_balance_cents:'0', credit_cents:'0',
  invoice_gross_cents:'150000', fee_eligible_gross_cents:'150000', lumper_reimbursement_cents:'0',
});
const receipt = Object.freeze({...scope, paid_at:'2024-12-09T05:00:00Z', payment_amount_cents:123450});
const payment = Object.freeze({...receipt, id:'s1', status:'paid', payment_reference:'confirmed'});
const labels = (docs=[original], weeks=[total], payments=[payment], receipts=[]) =>
  paidStatementLabels(operator, docs, weeks, payments, receipts);

test('a confirmed settlement supersedes the historical Unpaid caption without modifying the PDF record', () => {
  const result = labels().get('pdf');
  assert.match(result.title,/^Original statement .*\$1,234\.50$/);
  assert.doesNotMatch(result.title,/Unpaid|Draft/);
  assert.equal(result.paidDate,'Dec 8, 2024');
  assert.match(original.title,/Unpaid$/);
});

test('an exact freight payment takes precedence over the original office draft, as in PAY', () => {
  const draft = {...original,title:'Draft | Dec 2, 2024 – Dec 8, 2024 | $1,234.50 net'};
  const work = [{...total, status:'draft', net_cents:null}];
  assert.equal(labels([draft],work,[],[receipt]).get('pdf').paidDate,'Dec 8, 2024');
  for (const bad of [{operator_id:'other'}, {week_start:'2024-12-09'}, {payment_amount_cents:201},
    {paid_at:'2099-01-01T00:00:00Z'}, {paid_at:'2024-12-01T00:00:00Z'}]) {
    assert.equal(labels([draft],work,[],[{...receipt,...bad}]).size,0);
  }
  assert.equal(labels([draft],work,[],[receipt,receipt]).size,0);
});

test('unverified, ambiguous, conflicting or other-driver evidence cannot label the document Paid', () => {
  assert.equal(labels([original],[],[],[]).size,0);
  assert.equal(labels([original, {...original,id:'second'}]).size,0);
  assert.equal(labels([original],[total,total]).size,0);
  assert.equal(labels([original],[{...total,verified_net_cents:'0'}]).size,0);
  assert.equal(labels([original],[{...total,operator_id:'other'}]).size,0);
  assert.equal(labels([original],[total],[payment],[{...receipt,payment_amount_cents:1}]).size,0);
  for (const bad of [{operator_id:'other'},{id:'other'}, {week_start:'2024-12-09'},
    {status:'draft'}, {payment_reference:' '}, {payment_amount_cents:0}, {paid_at:'2099-01-01T00:00:00Z'}]) {
    assert.equal(labels([original],[total],[{...payment,...bad}]).size,0);
  }
});

test('only a current office PDF for the matching full week and net is eligible', () => {
  for (const other of [{category:'eld'}, {category:'registration'}, {mime_type:'image/png'},
    {is_current:false},{is_ready:false},{operator_id:'other'}, {slot_key:'settlement.2024-12-02.other'},
    {slot_key:'settlement.2024-12-09.freight-office'}, {title:'Dec 3 - Dec 8, 2024 | $1,234.50 net'},
    {title:'Dec 2 - Dec 8, 2024 | $1.00 net | $2.00 net'}]) {
    assert.equal(officeStatement({...original,...other}, operator),null);
  }
  assert.equal(labels([{...original,title:'Dec 2 - Dec 8, 2024 | $1,234.51 net'}]).size,0);
});
