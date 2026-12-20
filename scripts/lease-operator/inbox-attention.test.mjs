import test from 'node:test';
import assert from 'node:assert/strict';
import {attentionDecisions,attentionGroups,attentionStatus} from '../../app/operator/inboxAttention.js';

const operators=[{id:'a',driver_name:'A'},{id:'b',driver_name:'B'}];
const load=(id,operatorId,flags={})=>({id,operatorId,group:'review',number:'L'+id,dispatch:{route:'na'},rules:[],
  actions:['Check this load'],money:{payment:'received'},...flags});
const alert=(id,level='review')=>({id:id+':pickup:1',operator:'a',number:'L'+id,label:'Pickup 1',level,message:'Verify Sent before resending.'});
const paid={rules:['bol_unlinked'],money:{payment:'manual_paid'},actions:['Link the pickup BOL']};

test('six reviews include a single dispatch check and three paid paperwork reminders',()=>{
  const rows=[
    load('1','a',{dispatch:{route:'unverified'},actions:['Verify Reply All recipients']}),
    load('2','a',{dispatch:{route:'missing'},actions:['Confirm the booking email thread']}),
    load('3','b',{actions:['Review the broker response']}),
    ...['4','5','6'].map(id=>load(id,'b',paid)),
    ...['history','waiting','costs','complete'].map(group=>load(group,'b',{group})),
  ];
  const items=attentionDecisions([],operators,{rows},{alerts:[alert('1')]});
  assert.equal(items.length,6);
  assert.equal(items.filter(i=>i.dispatch).length,1);
  assert.equal(items.filter(i=>i.tone==='info'&&i.focus==='documents').length,3);
  assert.equal(items[0].title,'Verify Reply All recipients');
  assert.equal(items[0].issue,'broker-hold');
  assert.match(items[0].detail,/Verify Sent/);
  assert.equal(rows[0].detail,undefined);
});
test('a dispatch-only verification opens its own stop, preserving the complete stop key',()=>{
  const rows=attentionDecisions([],operators,null,{alerts:[alert('1'),alert('2','waiting'),alert('3','action')]});
  assert.equal(rows.length,2);
  assert.equal(rows[0].loadId,'3');
  assert.equal(rows[0].tone,'urgent');
  assert.equal(rows[1].focus,'stop');
  assert.equal(rows[1].stopKey,'pickup:1');
});
test('group by workspace and load, keep all distinct actions and settlements',()=>{
  const primary={kind:'bol-rate',id:'1:bol-rate:77',operatorId:'a',loadId:'1',tone:'urgent'};
  const payment={kind:'settlement',id:'payment-a',operatorId:'a',tone:'info'};
  const items=attentionDecisions([primary,payment],operators,{rows:[load('1','a'),load('2','b',{number:'L1'}),load('outside','x')]},
    {alerts:[alert('1'),{...alert('3'),operator:'x'}]});
  const groups=attentionGroups(items);
  assert.equal(groups.length,3);
  assert.equal(groups[0].items.length,2);
  assert.equal(groups[0].items[0],primary);
  assert.equal(groups[0].items[1].dispatch,true);
  assert.equal(items.at(-1),payment);
});
test('missing or stale evidence never yields a clear zero',()=>{
  const status=patch=>attentionStatus({review:{},...patch});
  for(const pending of [{waiting:true},{dispatch:null},{bolPending:true},{review:{pending:true}}])assert.equal(status(pending),'checking');
  for(const partial of [{warnings:1},{error:'timed out'},{dispatch:{error:true}},{review:{error:true}},
    {review:{report:{truncated:true}}},{bolError:true},{brokerError:true}])assert.equal(status(partial),'partial');
  assert.equal(status({dispatch:{alerts:[]}}),'ready');
  assert.equal(status({}),'ready');
});
