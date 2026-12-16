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
