import test from 'node:test';
import assert from 'node:assert/strict';
import {preventiveReview} from '../../lib/narta-ai/preventive-review.js';

const observedAt='2026-12-14T15:00:00.000000+00:00';
const plus=minutes=>new Date(Date.parse(observedAt)+minutes*60000).toISOString();
const pickup={kind:'pickup',key:'p',site:'One',appointment:plus(60)};
const delivery={kind:'delivery',key:'d',site:'Two',appointment:plus(80)};
const load={id:'load',operatorId:'op',number:'123',driver:'Alex',status:'assigned',routeTruncated:false,
  stops:[pickup,delivery],detention:[]};
const status=(loads,extra={})=>({mode:'shadow',observedAt,loads,issues:[],rules:[],history:[],
  loadsChecked:loads.length,issuesCount:0,...extra});
const codes=(row,opts)=>preventiveReview(status([row],opts)).map(x=>x.code);

test('uses server clock, next exact stop and disjoint appointment windows',()=>{
  const [row]=preventiveReview(status([load]));
  assert.deepEqual([row.loadId,row.operatorId,row.stopKey,row.deadline,row.code],
    [load.id,load.operatorId,'p',pickup.appointment,'appointment_soon']);
  assert.equal(preventiveReview(status([{...load,status:'picked_up'}]))[0].stopKey,'d');
  for(const minutes of [-1,0,45,120.01,121]){
    assert.deepEqual(codes({...load,stops:[{...pickup,appointment:plus(minutes)},delivery]}),[]);
  }
  for(const appointment of [plus(46),plus(120),'2026-12-14T10:00:00-06:00']){
    assert.deepEqual(codes({...load,stops:[{...pickup,appointment}]}),['appointment_soon']);
  }
  assert.deepEqual(codes(load,{issues:[{rule_code:'appointment_review',load_id:load.id,stop_key:'p'}]}),[]);
});

test('suppresses past, checked-in, ambiguous, truncated and timezone-free evidence',()=>{
  for(const patch of [{routeTruncated:true},{stops:[pickup,pickup]},{stops:[null,delivery]},
    {stops:[{...pickup,appointment:'2026-12-14T16:30:00'}]},{stops:[{...pickup,checkedInAt:plus(-2)},delivery]},
    {stops:[{...pickup,handledAt:plus(-2)}]},{stops:[{...pickup,doneAt:'bad'},delivery]},
    {stops:[{...delivery,podLinked:true}]},{status:'delivered'},{status:'cancelled'},{operatorId:null}])
    assert.deepEqual(codes({...load,...patch}),[]);
  assert.deepEqual(preventiveReview(null),[]);
  assert.deepEqual(codes(load,{observedAt:'2026-02-31T13:00:00Z'}),[]);
  assert.deepEqual(codes(load,{mode:'automatic'}),[]);
  const multi={...load,stops:[{...pickup,doneAt:plus(-1)},{...pickup,key:'p2'},delivery],status:'picked_up'};
  assert.equal(preventiveReview(status([multi]))[0].stopKey,'p2');
});

test('presents only exact uncontacted detention timers and labels backup timers',()=>{
  const timer={id:'timer',stopKey:'p',checkInAt:plus(-60),notifyAt:plus(30),brokerRule:false,contactedAt:null};
  const waiting={...load,stops:[{...pickup,checkedInAt:plus(-61)}],detention:[timer]};
  const [row]=preventiveReview(status([waiting]));
  assert.equal(row.code,'detention_soon');
  assert.match(row.label,/Backup/);
  assert.match(row.action,/RateCon/);
  const current={...waiting,detention:[{...timer,brokerRule:true}]};
  assert.doesNotMatch(preventiveReview(status([current]))[0].label,/Backup/);
  for(const patch of [{stopKey:'other'},{checkInAt:plus(1)},{contactedAt:plus(-1)},
    {notifyAt:plus(15)},{notifyAt:plus(31)},{notifyAt:'bad'}]){
    assert.deepEqual(codes({...waiting,detention:[{...timer,...patch}]}),[]);
  }
  assert.deepEqual(codes({...waiting,detention:[timer,timer]}),[]);
  assert.deepEqual(codes(waiting,{issues:[{rule_code:'detention_contact',load_id:'load',stop_key:'p'}]}),[]);
});

test('an exact later check-in takes priority over a stale earlier appointment',()=>{
  const timer={id:'arrived',stopKey:'d',checkInAt:plus(-50),notifyAt:plus(20),brokerRule:true,contactedAt:null};
  const waiting={...load,stops:[pickup,{...delivery,checkedInAt:plus(-50)}],detention:[timer]};
  const rows=preventiveReview(status([waiting]));
  assert.deepEqual(rows.map(x=>[x.code,x.stopKey]),[['detention_soon','d']]);
  for(const change of [{contactedAt:plus(-1)},{notifyAt:plus(15)},{stopKey:'missing'}]){
    assert.deepEqual(codes({...waiting,detention:[{...timer,...change}]}),[]);
  }
  assert.deepEqual(codes({...waiting,detention:[timer,{...timer,stopKey:'p'}]}),[]);
  assert.deepEqual(codes({...waiting,stops:[pickup,{...delivery,doneAt:plus(-5)}]}),[]);
});

const submitted={channel:'FIRSTLINE_FACTORED',state:'submitted',submittedAt:'2026-12-11T16:01:00Z',
  acknowledgedAt:'2026-12-11T16:02:00Z',invoiceNumber:'NEX-123',fundingVerified:false,paidAt:null,deliveryDisputed:false};
const delivered={...load,status:'delivered',billing:submitted,docs:{pod:1}};
test('requires two full Chicago weekdays after acknowledgment, no funding or disputes',()=>{
  const wed={observedAt:'2026-12-16T06:00:00Z'};
  assert.deepEqual(codes(delivered),[]); // Monday, after Friday receipt
  assert.deepEqual(codes(delivered,{observedAt:'2026-12-16T05:59:59Z'}),[]); // Tuesday CT
  assert.deepEqual(codes(delivered,wed),['funding_review']);
  for(const patch of [{manualPaid:true},{fundingVerified:true},{state:'paid_recorded'},{paidAt:plus(-2)},
    {channel:'OTHER'},{deliveryDisputed:true},{acknowledgedAt:null},{acknowledgedAt:'2026-12-10T09:00:00Z'}]){
    assert.deepEqual(codes({...delivered,billing:{...submitted,...patch}},wed),[]);
  }
});

test('driver deadline is a Chicago calendar date, separate from factor funding',()=>{
  const row={...delivered,billing:{...submitted,state:'funded_verified',fundingVerified:true},
    payout:{applicable:true,paidAt:null,deadline:'2026-03-09'}};
  for(const [time,expected] of [['2026-03-08T05:59:59Z',null],['2026-03-08T06:00:00Z','tomorrow'],
    ['2026-03-09T05:00:00Z','today'],['2026-03-10T05:00:00Z',null]]){
    const warnings=preventiveReview(status([row],{observedAt:time}));
    if(expected)assert.ok(warnings[0].label.includes(expected));else assert.deepEqual(warnings,[]);
  }
  for(const patch of [{paidAt:plus(-1)},{applicable:false},{deadline:'2026-02-30'}])
    assert.deepEqual(codes({...row,payout:{...row.payout,deadline:'2026-12-14',...patch}}),[]);
});

test('honors included and added lumper treatments and never calculates a loss',()=>{
  const row={...delivered,grossCents:100000,lumperCents:15000,lumperApproved:true};
  for(const amountCents of [100000,115000,125000,null,'112000',-500,0]){
    assert.deepEqual(codes({...row,billing:{...submitted,amountCents}}),[]);
  }
  const mismatch={...row,billing:{...submitted,amountCents:102000}};
  assert.deepEqual(codes(mismatch),['lumper_reconcile']);
  assert.deepEqual(codes({...mismatch,lumperApproved:false}),[]);
});

test('flags conflicting active records once without hiding the next stop or mutating evidence',()=>{
  const active={...delivered,status:'picked_up'}, data=status([active,active]);
  const before=structuredClone(data),rows=preventiveReview(data);
  assert.deepEqual(rows.map(x=>x.code),['appointment_soon','active_billed']);
  assert.deepEqual(data,before);
  assert.deepEqual(codes({...active,docs:{pod:0}}),['appointment_soon']);
});

test('proven historical delivery retires route warnings only, preserving financial review',()=>{
  const historical={...delivered,status:'assigned',provenDeliveryDate:'2026-12-13'};
  assert.deepEqual(codes(historical),[]);
  assert.deepEqual(codes({...historical,payout:{applicable:true,paidAt:null,deadline:'2026-12-14'}}),['settlement_soon']);
  assert.deepEqual(codes(historical,{observedAt:'2026-12-16T06:00:00Z'}),['funding_review']);
  for(const date of [null,'invalid','2026-12-14','2026-12-15']){
    assert.deepEqual(codes({...historical,provenDeliveryDate:date}),['appointment_soon','active_billed']);
  }
});

test('a finished unbilled stop can prompt detention review without inferring a charge',()=>{
  const stop={...delivery,appointment:plus(-160),checkedInAt:plus(-190),handledAt:plus(-40),doneAt:plus(-32)};
  const done={...load,status:'delivered',billing:{state:'not_submitted'},stops:[stop]};
  const [hint]=preventiveReview(status([done]));
  assert.equal(hint.code,'detention_review');
  assert.equal(hint.stopKey,'d');
  assert.match(hint.action,/120 minutes/);
  for(const edit of [{appointment:plus(-159)},{checkedInAt:plus(-158)},{checkedInAt:null},
    {doneAt:null},{handledAt:null},{appointment:'2026-12-14'},{doneAt:plus(1)}])
    assert.deepEqual(codes({...done,stops:[{...stop,...edit}]}),[]);
  for(const patch of [{routeTruncated:true},{stops:[stop,stop]},{billing:null},{billing:{state:'submitted'}}])
    assert.deepEqual(codes({...done,...patch}),[]);
  assert.deepEqual(codes(done,{issues:[{load_id:'load',stop_key:'d',rule_code:'detention_contact'}]}),[]);
});
