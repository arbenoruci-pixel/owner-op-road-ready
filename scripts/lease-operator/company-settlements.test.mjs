import test from 'node:test';
import assert from 'node:assert/strict';
import {relayPayPeriods} from '../../app/operator/relayPayPeriod.js';
import {settlementInbox} from '../../app/operator/payInbox.js';

const documents=[7,14,21].flatMap((end,i)=>{
  const date='2026-11-'+String(end).padStart(2,'0');
  const range='Nov '+(end-6)+'–'+end+', 2026';
  return [
    {id:'report-'+i,slot_key:'relay.statement.reference'+i,title:range+' · $1,000.00 gross · Amazon paid Nov 28'},
    {id:'draft-'+i,slot_key:'settlement.'+date+'.reference'+i,
      title:(i===2?'Corrected draft | '+range+' · $835.15 net after insurance':'Draft settlement | '+range),revision:i+1},
  ];
});
const rows=docs=>settlementInbox(relayPayPeriods(docs),[],[],[],docs);
test('three Relay statements without loads are three driver weeks, with no inferred payment',()=>{
  const list=rows([...documents,{id:'other',slot_key:'reconciliation.duplicate.reference2',title:'Duplicate settlement payment'}]);
  assert.deepEqual(list.map(r=>r.end),['2026-11-21','2026-11-14','2026-11-07']);
  assert.deepEqual(list.map(r=>r.status),['Draft','Draft','Draft']);
  assert.equal(list[0].amount,83515);
  assert.equal(list[0].periods[0].draft.id,'draft-2');
  assert.ok(list.every(row=>!row.paidDate));
});
test('standalone saved statements remain visible and payments cannot create extra weeks',()=>{
  const list=rows([documents[1],{id:'payment',slot_key:'payment.zelle.transfer',title:'Payment'}]);
  assert.equal(list.length,1);
  assert.equal(list[0].walletStatements[0].doc.id,'draft-0');
  assert.equal(list[0].status,'Draft');
});
