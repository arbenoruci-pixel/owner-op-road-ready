import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareConfirmedDelivery} from '../../lib/owner-op-cloud/confirmedDutyDeliveryCore.js';
import {planHistoryRepair} from '../../source/src/core/compliance/repairHistory.js';
import {certificationContent} from '../../source/src/modules/logbook/certificationV110.js';
import {officerSignedFingerprint} from '../../source/src/modules/smart-import/officerSimulation.js';

const day='2026-09-17', at=new Date('2026-09-22T10:00:00Z');
function fixture() {
  const driverId='driver_primary';
  const moment=Date.parse(day+'T04:00:00Z');
  const tap=(startMin,endMin,status)=>({id:'live_'+(moment+startMin*60000+3500),
    status,startMin,endMin,source:'live_status',city:'Example',state:'NJ'});
  const events=[tap(60,61,'SB'),tap(240,241,'OFF'),tap(470,540,'ON')];
  const state={activeDriverId:driverId,teamDrivers:[{id:driverId,name:'Test Driver'}],driver:{name:'Test Driver',truck:'QA'},
    driverProfile:{name:'Test Driver'},homeTerminalTimeZone:'America/New_York',activeDay:day,currentStatus:'OFF',
    teamLogbooksByDriverId:{driver_b:{eventsByDay:{'2026-09-16':[{id:'foreign',startMin:80,endMin:90,status:'ON'}]}}},
    eventsByDay:{[day]:events},formByDay:{},routeLegsByDay:{},logbookEditHistoryByDay:{},inspectionByDay:{},
    manualDrivingSession:null,liveNonDrivingDuty:null,signatureByDay:{},certifyStatus:{}};
  const content=certificationContent(state,day);
  const fingerprint=officerSignedFingerprint(content);
  state.signatureByDay[day]={signed:true,driverName:'Test Driver',signedAt:at.getTime()-600000,
    certifiedContent:content,certifiedFingerprint:fingerprint,certificationContext:{version:1,form:content.form,homeTimezone:content.homeTimezone}};
  state.certifyStatus[day]='Certified';
  const available=planHistoryRepair(state,at).candidates;
  assert.equal(available.length,2,'model two eligible intervals, only one authorized');
  const candidate=available.find(item=>item.startMin===61 && item.endMin===240);
  const fields=['id','day','startMin','endMin','status','anchorDay','anchorId','nextDay','nextId'];
  const authorized=Object.fromEntries(fields.map(key=>[key,candidate[key]]));
  return {state,manifest:{version:1,driverId,candidates:[authorized],signatures:{[day]:fingerprint}}};
}

test('one exact authorization appends only the named gap and retains the signed version and other driver',()=>{
  const {state,manifest}=fixture(),before=structuredClone(state);
  const done=prepareConfirmedDelivery(state,manifest,at);
  assert.equal(done.ok,true,done.reason);
  assert.deepEqual(done.days,[day]);
  assert.deepEqual(done.candidateIds,manifest.candidates.map(c=>c.id));
  const original=before.eventsByDay[day], rows=done.state.eventsByDay[day];
  assert.deepEqual(rows.filter(e=>original.some(o=>e.id===o.id)),original);
  const added=rows.filter(e=>!original.some(o=>e.id===o.id));
  assert.deepEqual(added.map(e=>[e.status,e.startMin,e.endMin,e.previousEventId,e.nextEventId]),
    [['SB',61,240,original[0].id,original[1].id]]);
  assert.deepEqual(done.state.signatureByDay,before.signatureByDay);
  assert.equal(done.state.certifyStatus[day],'Needs Recertification');
  assert.deepEqual(done.state.teamLogbooksByDriverId,before.teamLogbooksByDriverId);
  assert.deepEqual(done.state.routeLegsByDay,before.routeLegsByDay);
  assert.deepEqual(state,before);
});

test('missing signature, changed scope or competing edits reject the entire request without changing the book',()=>{
  const mutations=[
    (book)=>{ book.activeDriverId='driver_b'; },
    (book)=>{ book.eventsByDay[day][0].endMin+=1; },
    (book)=>{ book.eventsByDay[day][0].paperLogEndV110315=true; },
    (book)=>{ book.eventsByDay[day][1].startMin+=1; },
    (book)=>{ book.signatureByDay[day].certifiedFingerprint='different'; },
    (_,manifest)=>{ delete manifest.signatures[day]; },
    (_,manifest)=>{ manifest.driverId='driver_b'; },
    (_,manifest)=>{ manifest.candidates[0].status='OFF'; },
    (_,manifest)=>{ manifest.candidates[0].nextId='unrelated'; },
    (_,manifest)=>{ manifest.candidates[0].endMin+=1; },
    (_,manifest)=>{ manifest.candidates.push({...manifest.candidates[0]}); },
  ];
  for (const change of mutations) {
    const {state,manifest}=fixture();
    change(state,manifest);
    const before=structuredClone(state);
    const result=prepareConfirmedDelivery(state,manifest,at);
    assert.equal(result.ok,false,change.toString());
    assert.deepEqual(state,before);
  }
});


test('an explicit end on the following status keeps its recorded start as a boundary for the preceding gap',()=>{
  const {state,manifest}=fixture();
  const upcoming=state.eventsByDay[day][1];
  assert.deepEqual([upcoming.status,upcoming.startMin,upcoming.endMin],['OFF',240,241]);
  upcoming.paperLogEndV110315=true;
  const before=structuredClone(state);
  const repaired=prepareConfirmedDelivery(state,manifest,at);
  assert.equal(repaired.ok,true,repaired.reason);
  assert.deepEqual(repaired.candidateIds,[manifest.candidates[0].id]);
  const rows=repaired.state.eventsByDay[day];
  assert.deepEqual(rows.find(row=>row.id===upcoming.id),before.eventsByDay[day][1]);
  const inserted=rows.filter(row=>!before.eventsByDay[day].some(existing=>existing.id===row.id));
  assert.deepEqual(inserted.map(row=>[row.status,row.startMin,row.endMin]),[['SB',61,240]]);
  assert.equal(planHistoryRepair(state,at).candidates.some(row=>row.anchorId===upcoming.id),false,
    'the explicitly ended OFF cannot continue into the next gap');
  assert.deepEqual(state,before);
});
