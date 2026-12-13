import test from 'node:test';
import assert from 'node:assert/strict';
import {groupBrokerMemo,memoGuidance,priorityLabel,brokerMemoBucket,partitionBrokerMemo,memoArchiveSelection} from '../../lib/narta-ai/office-dashboard.js';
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

test('only active-load actionable evidence appears first; archive and review retain all sources',()=>{
  const make=(memoId,change={})=>({memoId,loadId:'a',messageId:'m'+memoId,loadStatus:'assigned',category:'updates',quote:'Please message after loading.',...change});
  const items=[make('a'),make('b',{category:'tracking',quote:'Yes, Chain tracking is active for load #258740, and we can see the driver’s location.'}),
    make('c',{sender:'docs@nartaexpress.com',quote:'Please find attached the pickup paperwork.'}),
    make('d',{category:'other',quote:'Please confirm receipt.'}),
    make('e',{loadStatus:'delivered'}),make('f',{archived:true}),
    make('g',{category:'temperature',quote:'RC 50F BOL 55F',sender:'docs@nartaexpress.com'}),
    make('h',{category:'tracking',quote:'Tracking is not active; please fix.'})];
  const b=partitionBrokerMemo([...items,items[0]]);
  assert.deepEqual(b.action.map(x=>x.memoId),['a','g','h']);
  assert.deepEqual(b.review.map(x=>x.memoId),['b','c','d']);
  assert.deepEqual(b.archive.map(x=>x.memoId),['e','f']);
  assert.equal(b.action.length+b.review.length+b.archive.length,items.length);
  assert.deepEqual(memoArchiveSelection([items[0]]),[{memoId:'a',loadId:'a',messageId:'ma'}]);
  assert.equal(brokerMemoBucket(make('i',{loadStatus:null})), 'review');
});
