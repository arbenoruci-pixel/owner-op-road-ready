import test from 'node:test';
import assert from 'node:assert/strict';
import {groupBrokerMemo,memoGuidance,priorityLabel} from '../../lib/narta-ai/office-dashboard.js';
test('explicit RC/BOL reefer conflict requests confirmation and never chooses a setpoint',()=>{
  const g=memoGuidance({quote:'Let me know for temp please RC it’s 50F BOL it’s 55F Let me know temperature you want me to follow'});
  assert.equal(g.title,'Temperature conflict');
  assert.equal(g.actor,'dispatch');
  assert.equal(g.priority,'urgent');
  assert.match(g.action,/50°F.*55°F.*written confirmation/);
  assert.notEqual(memoGuidance({quote:'RC 50F BOL 50F'}).title,'Temperature conflict');
  assert.notEqual(memoGuidance({quote:'RC 50 BOL 55'}).title,'Temperature conflict');
  assert.notEqual(memoGuidance({quote:'RC 50F BOL missing'}).title,'Temperature conflict');
});
test('memo groups current evidence by operator and load, prioritizes explicit problems, preserves all items',()=>{
  const a={operatorId:'o1',loadId:'a',category:'billing',quote:'Check rate',receivedAt:'2026-12-13T10:00:00Z'};
  const b={operatorId:'o1',loadId:'b',category:'delay',quote:'Facility closed',receivedAt:'2026-12-13T09:00:00Z'};
  const c={operatorId:'o1',loadId:'a',quote:'RC 50F BOL 55F',receivedAt:'2026-12-13T11:00:00Z'};
  const d={operatorId:'o2',loadId:'a',category:'billing',quote:'Separate driver'};
  const items=[a,b,c,d];const g=groupBrokerMemo(items);
  assert.equal(g.length,3);assert.equal(g.flatMap(x=>x.items).length,4);
  assert.equal(g[0].items[0].evidence,c);assert.equal(g[0].items[1].evidence,a);
  assert.deepEqual(items,[a,b,c,d]);assert.equal(priorityLabel('unknown'),'Needs review');
  assert.equal(groupBrokerMemo([{quote:'a'},{quote:'b'}]).length,2);
});
