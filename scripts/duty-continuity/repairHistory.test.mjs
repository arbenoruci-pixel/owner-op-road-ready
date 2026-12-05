import assert from 'node:assert/strict';
import test from 'node:test';
import {planHistoryRepair,applyHistoryRepair} from '../../source/src/core/compliance/repairHistory.js';
import {certificationContent,certificationStatusV1032,createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';
import {officerSignedFingerprint} from '../../source/src/modules/smart-import/officerSimulation.js';

const first='2026-09-30', day='2026-10-01', next='2026-10-02', now=new Date('2026-10-05T15:00:00Z');
function row(date,startMin,endMin,status,tap=startMin,offset=4) {
  const epoch=Date.parse(date+'T00:00:00Z')+(tap+offset*60)*60000+4321+status.charCodeAt(0);
  return {id:'live_'+epoch,source:'live_status',status,startMin,endMin,city:'Example',state:'PA'};
}
function book() {
  return {activeDriverId:'a',driverProfile:{name:'Tester'},driver:{name:'Tester'},teamDrivers:[{id:'a',name:'Tester'}],
    homeTerminalTimeZone:'America/New_York', eventsByDay:{
      [first]:[row(first,700,701,'SB')],
      [day]:[row(day,200,250,'ON',210),row(day,250,590,'D'),row(day,590,625,'OFF',625),
        row(day,625,990,'D'),row(day,990,1020,'SB',1020)],
      [next]:[row(next,370,470,'ON',380)]},signatureByDay:{},certifyStatus:{}};
}
function legacySignature(state,date) {
  const content=certificationContent(state,date);
  return {signed:true,signedAt:1,driverName:'Tester',certifiedContent:content,
    certificationContext:{version:1,form:content.form,homeTimezone:content.homeTimezone},certifiedFingerprint:officerSignedFingerprint(content)};
}
const spans=plan=>plan.candidates.map(c=>[c.day,c.startMin,c.endMin,c.status]);

test('both sides of each witnessed midnight are candidates; save preserves signed originals and requests recertification',()=>{
  const state=book();
  for(const d of [first,day,next]){state.signatureByDay[d]=legacySignature(state,d);state.certifyStatus[d]='Certified';}
  const original=structuredClone(state),plan=planHistoryRepair(state,now);
  assert.deepEqual(spans(plan),[[first,701,1440,'SB'],[day,0,200,'SB'],[day,1020,1440,'SB'],[next,0,370,'SB']]);
  const applied=applyHistoryRepair(state,plan,now);
  assert.equal(applied.ok,true);
  assert.equal(applied.state.signatureByDay,state.signatureByDay);
  assert.deepEqual(applied.days,[first,day,next]);
  assert.equal(applied.state.certifyStatus[day],'Needs Recertification');
  assert.equal(certificationStatusV1032(applied.state,day).changed,true);
  const resigned=createCertificationRecord(applied.state,day,{now:now.getTime(),driverName:'Tester'});
  assert.equal(resigned.certificationHistory.at(-1).certifiedFingerprint,state.signatureByDay[day].certifiedFingerprint);
  for(const d of applied.days) {
    for (const originalEvent of state.eventsByDay[d]) assert.ok(applied.state.eventsByDay[d].includes(originalEvent));
    for (const correction of applied.state.eventsByDay[d].filter(r=>r.source==='driver_confirmed_duty_continuation')) {
      assert.equal(correction.driverId,'a'); assert.ok(correction.previousEventId && correction.nextEventId);
      assert.equal(correction.recordedAt,now.getTime()); assert.equal(correction.manualMiles,undefined);
    }
  }
  assert.equal(applyHistoryRepair(applied.state,plan,now).ok,false);
  assert.deepEqual(state,original);
});

test('selected intervals apply independently across signed midnights and keep the remaining preview actionable',()=>{
  const state=book();for(const d of [first,day,next]){state.signatureByDay[d]=legacySignature(state,d);state.certifyStatus[d]='Certified';}
  const original=planHistoryRepair(state,now);
  for(const firstPick of [0,1,2,3]){
    const partial=applyHistoryRepair(state,original,now,[original.candidates[firstPick].id]);
    assert.ok(partial.ok);
    const updated=planHistoryRepair(partial.state,now);
    assert.deepEqual(updated.candidates.map(c=>c.id),original.candidates.filter((_,i)=>i!==firstPick).map(c=>c.id));
    assert.ok(applyHistoryRepair(partial.state,updated,now).ok);
  }
});

test('same-day captured breaks, on-duty and off-duty continuations, terminal timezone and active-day stop',()=>{
  for(const status of ['ON','OFF','SB']){
    const state=book();
    state.eventsByDay={[day]:[row(day,240,241,status),row(day,620,650,'D',626)]};
    const plan=planHistoryRepair(state,now);
    assert.deepEqual(spans(plan),[[day,241,620,status]]);
    assert.equal(planHistoryRepair(state,new Date(day+'T15:00:00Z')).candidates.length,0);
    state.homeTerminalTimeZone='America/Chicago'; assert.equal(planHistoryRepair(state,now).candidates.length,0);
  }
});

test('unsigned and signed conflicts, withdrawn edits, explicit ends and foreign records cannot be suggested',()=>{
  const modifiers=[
    s=>{s.eventsByDay[first][0].status='D';},
    s=>{s.eventsByDay[first][0].source='manual';},
    s=>{s.eventsByDay[first][0].paperLogEndV110315=true;},
    s=>{s.eventsByDay[first][0].manualEndLocked=true;},s=>{s.eventsByDay[first][0].explicitEndLocked=true;},
    s=>{s.eventsByDay[first][0].manualEndUpdatedAt=1000;},
    s=>{s.eventsByDay[first][0].endMin+=13;},
    s=>{s.eventsByDay[first][0].startMin-=400;s.eventsByDay[first][0].endMin=700;},
    s=>{s.eventsByDay[first][0].specialMode='personal_conveyance';},
    s=>{s.eventsByDay[first][0].deletedAt=100;},
    s=>{s.eventsByDay[first][0].driverId='b';},
    s=>{s.teamLogbooksByDriverId={b:{eventsByDay:{[first]:structuredClone(s.eventsByDay[first])}}};},
    s=>{s.logbookEditHistoryByDay={[first]:[{kind:'delete'}]};},
    s=>{s.eventsByDay[first].push(row(first,695,710,'D'));},
    s=>{s.eventsByDay[day][0].source='manual';},
    s=>{s.signatureByDay[first]=legacySignature(s,first);s.signatureByDay[first].certifiedFingerprint+='!';},
    s=>{s.signatureByDay[first]=legacySignature(s,first);s.signatureByDay[first].certifiedContent.events[0].status='OFF';},
    s=>{s.signatureByDay[first]=legacySignature(s,first);s.signatureByDay[first].driverName='Other driver';},
    s=>{s.eventsByDay['2026-09-28']=s.eventsByDay[first];delete s.eventsByDay[first];},
  ];
  for(const modify of modifiers){
    const state=book(); modify(state);
    assert.ok(!planHistoryRepair(state,now).candidates.some(c=>c.day===day && c.startMin===0),String(modify));
  }
});

test('no unknown date or clock-change day is filled, including between two trustworthy capture timestamps',()=>{
  const state=book();
  state.eventsByDay={'2026-10-31':[row('2026-10-31',1030,1031,'SB')],'2026-11-01':[row('2026-11-01',730,731,'SB',730,5)],
    '2026-11-02':[row('2026-11-02',680,690,'ON',680,5)]};
  assert.equal(planHistoryRepair(state,new Date('2026-11-05T18:00:00Z')).candidates.length,0);
  delete state.eventsByDay['2026-11-01']; assert.equal(planHistoryRepair(state,new Date('2026-11-05T18:00:00Z')).candidates.length,0);
});

test('changed anchor or day, duplicated selections, switched drivers, and forged previews are atomic failures',()=>{
  const state=book(),plan=planHistoryRepair(state,now);
  for(const edit of [
    s=>{s.eventsByDay[first][0].endMin+=2;},
    s=>{s.activeDriverId='b';},
    s=>{s.eventsByDay[day][1].endMin-=1;},
    s=>{s.certifyStatus[day]='Needs signature';},
  ]){
    const modified=structuredClone(state);edit(modified);
    const result=applyHistoryRepair(modified,plan,now);assert.equal(result.ok,false);assert.equal(result.state,modified);
  }
  const forged=structuredClone(plan);forged.candidates[0].status='D';assert.equal(applyHistoryRepair(state,forged,now).ok,false);
  const altered=structuredClone(plan);altered.candidates[0].startMin++;assert.equal(applyHistoryRepair(state,altered,now).ok,false);
  assert.equal(applyHistoryRepair(state,plan,now,[]).ok,false);
  assert.equal(applyHistoryRepair(state,plan,now,[plan.candidates[0].id,plan.candidates[0].id]).ok,false);
});

test('complete edit histories distinguish unrelated times, metadata, and demonstrably separate team books',()=>{
  const s=book(),left=s.eventsByDay[first][0],goal=planHistoryRepair(s,now).candidates.find(c=>c.day===day && c.startMin===0);
  const morning={...row(first,0,56,'OFF'),id:'manual-early',source:'manual'};
  const foreign=row(first,900,910,'ON'),foreignLater={...foreign,endMin:915};
  s.teamLogbooksByDriverId={b:{eventsByDay:{[first]:[foreignLater]}}};
  s.logbookEditHistoryByDay={[first]:[
    {kind:'insert',targetId:morning.id,beforeEvents:[left],afterEvents:[morning,left]},
    {kind:'edit',targetId:foreign.id,changedIds:[foreign.id],beforeEvents:[left,foreign],afterEvents:[left,foreignLater]},
    {kind:'edit',targetId:left.id,beforeEvents:[left],afterEvents:[{...left,note:'Added a reference'}]},
  ]};
  const isEligible=state=>planHistoryRepair(state,now).candidates.some(c=>c.id===goal.id);
  assert.ok(isEligible(s));
  const ambiguous=structuredClone(s);delete ambiguous.teamLogbooksByDriverId;assert.equal(isEligible(ambiguous),false);
  const dup=structuredClone(s);dup.teamLogbooksByDriverId.c=dup.teamLogbooksByDriverId.b;assert.equal(isEligible(dup),false);
  for(const bad of [
    {kind:'delete',targetId:'gone',beforeEvents:[{...left,id:'gone',startMin:698,endMin:704}],afterEvents:[]},
    {kind:'edit',targetId:left.id,beforeEvents:[{...left,endMin:left.endMin-1}],afterEvents:[left]},
    {kind:'edit',targetId:'unknown',beforeEvents:[left],afterEvents:[left]},
    {kind:'delete',targetId:'unknown',changedIds:['unknown']},
    {kind:'edit',targetId:morning.id,beforeEvents:[{...morning,startMin:710,endMin:718}],afterEvents:[morning]},
  ]) {
    const other=structuredClone(s);other.logbookEditHistoryByDay[first].push(bad);assert.equal(isEligible(other),false);
  }
});

test('signed corrected next ON ends the repair at its earlier accepted start, without adding any intervening work',()=>{
  const s=book(),arrived=s.eventsByDay[next][0];
  const old={...arrived,startMin:arrived.startMin+8,endMin:arrived.startMin+9,city:'Prior locality'};
  const history={kind:'edit',targetId:arrived.id,beforeEvents:[old],afterEvents:[arrived]};
  s.logbookEditHistoryByDay={[next]:[history]};s.signatureByDay[next]=legacySignature(s,next);s.certifyStatus[next]='Certified';
  const proposal=planHistoryRepair(s,now);
  assert.ok(proposal.candidates.some(c=>c.day===day && c.startMin===1020));
  assert.ok(proposal.candidates.some(c=>c.day===next && c.endMin===arrived.startMin));
  for(const change of [
    h=>{h.beforeEvents[0].startMin=arrived.startMin-1;},
    h=>{h.beforeEvents[0].status='OFF';},
    h=>{h.beforeEvents=[];},
    h=>{h.afterEvents[0].paperLogEndV110315=true;},
  ]) {
    const changed=structuredClone(s);change(changed.logbookEditHistoryByDay[next][0]);
    assert.ok(!planHistoryRepair(changed,now).candidates.some(c=>c.day===next && c.startMin===0));
  }
  const unsigned=structuredClone(s);delete unsigned.signatureByDay[next];delete unsigned.certifyStatus[next];
  assert.ok(!planHistoryRepair(unsigned,now).candidates.some(c=>c.day===next && c.startMin===0));
});

test('signed legacy session can end at a signed manual action; a historical manual day ending 23:59 can bridge to midnight',()=>{
  const s=book(),old=s.eventsByDay[first][0];
  Object.assign(old,{id:'legacy-status',startMin:704,endMin:1104,status:'OFF'});
  s.eventsByDay[day][0]={...s.eventsByDay[day][0],id:'manual-pretrip',source:'manual'};
  const sign=d=>{s.signatureByDay[d]=legacySignature(s,d);s.certifyStatus[d]='Certified';};
  sign(first);sign(day);
  const seen=()=>planHistoryRepair(s,now).candidates.filter(c=>c.anchorId===old.id);
  assert.equal(seen().length,2);
  old.id='old-paper';old.source='manual';old.endMin=1439;sign(first);
  assert.equal(seen().length,2);
  old.endMin=736;sign(first);assert.equal(seen().length,0);
  old.endMin=1439;old.manualEndLocked=true;sign(first);assert.equal(seen().length,0);
});

test('a signed checkpoint can bound OFF across midnight even with matching generated peer ID; do not transfer personal conveyance',()=>{
  const s=book();s.eventsByDay[first][0].status='OFF';
  const checkpoint={id:'certified_carry_'+day+'_OFF',status:'OFF',source:'certified_carry_forward',startMin:0,endMin:1440};
  s.eventsByDay[day]=[checkpoint];s.teamLogbooksByDriverId={b:{eventsByDay:{[day]:[structuredClone(checkpoint)]}}};
  for (const d of [first,day]) {s.signatureByDay[d]=legacySignature(s,d);s.certifyStatus[d]='Certified';}
  assert.ok(planHistoryRepair(s,now).candidates.some(c=>c.day===first && c.status==='OFF'));
  s.eventsByDay[first][0].specialMode='personal_conveyance';s.signatureByDay[first]=legacySignature(s,first);
  assert.ok(!planHistoryRepair(s,now).candidates.some(c=>c.day===first));
});

test('one missing Driving minute across midnight requires both recorded linked manual session endpoints and zero automatic evidence',()=>{
  const s=book();
  const driving={...row(first,1000,1439,'D',1000),crossMidnightContinues:true,manualMiles:153};
  const rollover={id:'original-rollover',source:'manual_drive_midnight_continuation',status:'D',startMin:0,endMin:20,
    crossMidnightContinuation:true,crossMidnightFromDay:first,crossMidnightFromEventId:driving.id,manualMiles:3};
  s.eventsByDay={[first]:[driving],[day]:[rollover]};
  const sign=state=>{for (const d of [first,day]) {state.signatureByDay[d]=legacySignature(state,d);state.certifyStatus[d]='Certified';}};
  sign(s);
  const plan=planHistoryRepair(s,now);
  assert.deepEqual(spans(plan),[[first,1439,1440,'D']]);
  const fixed=applyHistoryRepair(s,plan,now);
  assert.ok(fixed.ok);
  assert.equal(fixed.state.eventsByDay[first][0].manualMiles,153);
  assert.equal(fixed.state.eventsByDay[first][1].manualMiles,undefined);
  assert.equal(fixed.state.eventsByDay[day][0].manualMiles,3);
  for (const set of [
    z=>{z.eventsByDay[first][0].crossMidnightContinues=false;},
    z=>{z.eventsByDay[first][0].endMin=1405;},
    z=>{z.eventsByDay[first][0].vehicleGateway=true;},
    z=>{z.eventsByDay[day][0].crossMidnightFromEventId='another';},
    z=>{z.eventsByDay[day][0].autoRecorded=true;},
  ]) {const bad=structuredClone(s);set(bad);sign(bad);assert.equal(planHistoryRepair(bad,now).candidates.length,0,String(set));}
});

test('only minutes before the very first conflicting saved duty are repaired, including across two dates',()=>{
  const s=book();const right=s.eventsByDay[next][0],earlier=row(next,200,230,'D',225),later={...earlier,startMin:411,endMin:450};
  for(const d of [day,next]){s.signatureByDay[d]=legacySignature(s,d);s.certifyStatus[d]='Certified';}
  s.logbookEditHistoryByDay={[next]:[{kind:'edit',targetId:earlier.id,beforeEvents:[earlier,right],afterEvents:[later,right]}]};
  const plan=planHistoryRepair(s,now);
  assert.ok(plan.candidates.some(c=>c.day===day && c.startMin===1020));
  const prefix=plan.candidates.find(c=>c.day===next);
  assert.equal(prefix.startMin,0);assert.equal(prefix.endMin,200);assert.equal(prefix.status,'SB');
  assert.ok(plan.excluded.some(c=>c.day===next && c.startMin===200 && c.endMin===right.startMin));
  const result=applyHistoryRepair(s,plan,now,[prefix.id]);assert.ok(result.ok);
  assert.deepEqual(result.state.eventsByDay[next][0].stoppedAtPriorDutyEdit,
    {day:next,eventId:earlier.id,minute:200,status:'D'});
  assert.ok(!planHistoryRepair(result.state,now).candidates.some(c=>c.day===next && c.startMin>=200));
});
