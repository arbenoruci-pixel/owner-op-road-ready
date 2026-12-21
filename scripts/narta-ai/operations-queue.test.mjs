import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operationsQueue,caseAge,caseOwner,stopHint,extraDisplay} from '../../lib/narta-ai/operations-queue.js';

const issue={operator_id:'operator',load_id:'id',loadNumber:'DUP',rule_code:'pod_unlinked',source_key:'d1:v',stop_key:'d1',version:'v1'};
test('group by exact assignment, preserve stops and retain unresolved prior cases without duplicating recurrences',()=>{
 const other={...issue,source_key:'d2:v',stop_key:'d2'};
 const stale={...issue,source_key:'d1:old'};
 const data={issues:[issue,other,issue,{...issue,load_id:'id2'},{...issue,operator_id:'new'}],priorCases:[other,stale,stale]};
 const {current,prior}=operationsQueue(data);
 assert.deepEqual(current.map(x=>x.items.length),[2,1,1]);
 assert.equal(prior.length,1);
 assert.deepEqual(prior[0].items,[stale]);
 assert.deepEqual(operationsQueue({}),{current:[],prior:[]});
 assert.equal(data.issues.length,5);
});
test('same-site delivery is identified by stop number, never site, load number or another driver',()=>{
 const stops=[{key:'p1'},{key:'d1',site:'Same'},{key:'d2',site:'Same'}];
 const loads=[{id:'id',operatorId:'operator',stops}];
 assert.equal(stopHint(issue,loads),'Stop 2 · Same');
 assert.equal(stopHint({...issue,stop_key:'d2'},loads),'Stop 3 · Same');
 assert.equal(stopHint({...issue,operator_id:'new'},loads),'');
 assert.equal(stopHint({...issue,stop_key:'missing'},loads),'');
 assert.equal(stopHint(issue,[{...loads[0],stops:[...stops,stops[1]]}]),'');
});
test('use snapshot time for case age and do not guess a missing start',()=>{
 const asOf='2026-12-14T00:15:00-06:00';
 assert.equal(caseAge('2026-12-13T22:30:00-06:00',asOf),'1 h 45 min');
 assert.equal(caseAge('2026-12-12T23:15:00-06:00',asOf),'1 d 1 h');
 assert.equal(caseAge(null,asOf),'');
 assert.equal(caseAge('2026-12-17T22:00:00Z',asOf),'');
 assert.equal(caseOwner('pod_unlinked'),'Driver + dispatch');
 assert.equal(caseOwner('lumper_unapproved'),'Billing');
});
test('receipt hints, incomplete requests and office entries cannot establish approval or payment',()=>{
 const display=(kind,stage)=>extraDisplay({kind,stage,amount_cents:3000});
 assert.equal(display('parking','check_document').showAmount,false);
 assert.equal(display('tonu','check_cancellation').showAmount,false);
 assert.equal(display('detention','contact_recorded').showAmount,false);
 assert.equal(display('parking','rate_approved').showAmount,false);
 assert.match(display('lumper','request_recorded').stage,/approval pending/);
 assert.match(display('lumper','requested').stage,/awaiting approval/);
 assert.equal(display('lumper','rate_approved').stage,'Rate approved');
 assert.equal(display('tonu','tonu_confirmed').showAmount,true);
 assert.equal(display('parking','ledger_credit').stage,'Linked credit posted');
 assert.equal(display('detention','ledger_posted').stage,'Office entry posted');
});

const bol={...issue,rule_code:'bol_unlinked',source_key:'p1:v',stop_key:'p1'};
const pickup={key:'p1',kind:'pickup',doneAt:'2026-12-04T00:00:00Z',bolLinked:false};
const drop={key:'d1',kind:'delivery',podLinked:true};
const paid={id:'id',operatorId:'operator',status:'delivered',routeTruncated:false,docs:{pending:0},
 billing:{state:'paid_recorded',deliveryDisputed:false},stops:[pickup,drop]};
test('paid delivery filing is history, once, and a recurrence replaces the stale copy',()=>{
 for(const state of ['paid_recorded','funded_verified']){
  const data={issues:[bol,bol],priorCases:[bol],loads:[{...paid,billing:{...paid.billing,state}}]};
  const {current,prior}=operationsQueue(data);
  assert.equal(current.length,0);
  assert.equal(prior.length,1);
  assert.deepEqual(prior[0].items,[{...bol,paidPaperwork:true}]);
  assert.equal(bol.paidPaperwork,undefined);
 }
});
test('keep any remaining POD, payment, correction and charge reviews in one live group',()=>{
 const items=['pod_unlinked','payment_deadline','document_correction','lumper_unapproved','return_open']
  .map(rule_code=>({...issue,rule_code}));
 const {current,prior}=operationsQueue({issues:[bol,...items],loads:[paid],priorCases:[bol,...items]});
 assert.equal(current.length,1);
 assert.deepEqual(current[0].items,items);
 assert.deepEqual(prior[0].items,[{...bol,paidPaperwork:true}]);
});
test('only a matching, fully proven paid delivery can retire a pickup filing',()=>{
 for(const patch of [
  {operatorId:'other'},{id:'other'},{status:'assigned'},{routeTruncated:true},{docs:{pending:1}},
  {billing:{state:'submitted',deliveryDisputed:false}},{billing:{...paid.billing,deliveryDisputed:true}},
  {correction:true},{returnOpen:true},{stops:[pickup]},{stops:[pickup,drop,{...drop,key:'d2',podLinked:false}]},
  {stops:[pickup,{...drop,terminalWorkflow:true}]},{stops:[{...pickup,pickupReopened:true},drop]},
  {stops:[{...pickup,doneAt:null},drop]},{stops:[pickup,pickup,drop]},
 ]){
  const {current,prior}=operationsQueue({issues:[bol],loads:[{...paid,...patch}]});
  assert.equal(prior.length,0);
  assert.deepEqual(current[0].items,[bol]);
 }
 assert.equal(operationsQueue({issues:[bol],loads:[paid,paid]}).current.length,1);
});
