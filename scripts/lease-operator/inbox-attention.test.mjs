import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewTrip} from '../../app/operator/loadReview.js';
import {attentionDecisions,attentionGroups,attentionStatus,partitionMailHolds} from '../../app/operator/inboxAttention.js';

const operators=[{id:'a',driver_name:'A'},{id:'b',driver_name:'B'}];
const load=(id,operatorId,flags={})=>({id,operatorId,group:'review',number:'L'+id,dispatch:{route:'na'},rules:[],
  actions:['Check this load'],money:{payment:'received'},...flags});
const alert=(id,level='review')=>({id:id+':pickup:1',operator:'a',number:'L'+id,label:'Pickup 1',level,message:'Verify Sent before resending.'});
const paid={rules:['bol_unlinked'],money:{payment:'manual_paid'},actions:['Link the pickup BOL']};

test('three paid BOLs leave action list, dispatch merges into the relevant live load',()=>{
  const rows=[
    load('1','a',{dispatch:{route:'unverified'},actions:['Verify Reply All recipients']}),
    load('2','a',{dispatch:{route:'missing'},actions:['Confirm the booking email thread']}),
    load('3','b',{actions:['Review the broker response']}),
    ...['4','5','6'].map(id=>reviewTrip(load(id,'b',{...paid,trip:'delivered',partial:false,actualDate:'2026-12-03',
      money:{...paid.money,driverPay:'paid',invoiceCents:100,marginCents:100},docs:{ratecon:1,pending:0},
      coverage:{pickups:1,bols:0,drops:1,pods:1},dispatch:{route:'na',actions:[]}}))),
    ...['history','waiting','costs','complete'].map(group=>load(group,'b',{group})),
  ];
  const items=attentionDecisions([],operators,{rows},{alerts:[alert('1')]});
  assert.equal(items.length,3);
  assert.equal(items.filter(i=>i.dispatch).length,1);
  assert.equal(items.filter(i=>i.tone==='info'&&i.focus==='documents').length,0);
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

test('one visible alert per load, no repeated requests for the same task or stop',()=>{
  const a={kind:'missing-pod',tone:'warning',operatorId:'a',loadId:'1',id:'1:pod'};
  const report={rows:[load('1','a',{actions:['Link the signed POD to the delivery']})]};
  assert.deepEqual(attentionDecisions([a],operators,report),[a]);
  const cards=attentionDecisions([],operators,report,{alerts:[alert('1'),alert('1')]});
  assert.equal(cards.length,1);
  assert.equal(cards[0].detail.match(/Verify Sent/g).length,1);
  assert.deepEqual(cards[0].stopKeys,['pickup:1']);
});
test('hold controls keep each separate job and never match just a load number',()=>{
  const h={jobId:'old',operatorId:'a',loadId:'1',event:'delivery_arrival',label:'Delivery arrival',loadNumber:'L1'};
  const pod={...h,event:'pod',label:'POD',jobId:'new'};
  const report={rows:[load('1','a',{priorArrivalJob:'old',actions:['Review held broker email before sending','Check the broker thread and team']})]};
  const {active,history}=partitionMailHolds([h,pod,{...h,operatorId:'b'},{...h,loadId:'2'}],report);
  assert.deepEqual(history,[h]);
  assert.equal(active.length,3);
  assert.equal(partitionMailHolds([h],null).active.length,1);
  const items=attentionDecisions([],operators,report,null,[h,pod,pod]);
  assert.equal(items.length,1);
  assert.equal(items[0].kind,'broker-holds');
  assert.deepEqual(items[0].holds,[h,pod]);
  assert.match(items[0].action,/Reply All/);
});
test('detention shows Chicago time, separate invoice and routing work survives',()=>{
  const report={rows:[load('1','a',{dispatch:{route:'missing',detentionAt:'2026-12-21T17:30:00Z'},
    actions:['Confirm the booking email thread','Confirm detention notice with the broker','Check invoice readiness']})]};
  const [item]=attentionDecisions([],operators,report);
  assert.match(item.title,/11:30 AM CT/);
  assert.equal(item.tone,'urgent');
  assert.match(item.action,/booking/);
  assert.match(item.action,/invoice/);
});
