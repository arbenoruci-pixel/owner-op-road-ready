import assert from 'node:assert/strict';
import test from 'node:test';
import {openDutyReview,parseDutyReviewFragment} from '../../source/src/app/reviewLink.js';
import {applyHistoryRepair,planHistoryRepair} from '../../source/src/core/compliance/repairHistory.js';
import {certificationContent} from '../../source/src/modules/logbook/certificationV110.js';
import {officerSignedFingerprint} from '../../source/src/modules/smart-import/officerSimulation.js';

const first='2026-10-01', second='2026-10-02', third='2026-10-03';
const now=new Date('2026-10-04T16:12:00Z');
const driverId='driver_primary';
function live(day,status,startMin,endMin) {
  const midnight=Date.parse(day+'T04:00:00Z');
  return {id:'live_'+(midnight+startMin*60000+15000),status,startMin,endMin,
    source:'live_status',city:'Example',state:'PA',note:status==='SB'?'Sleeper Berth':'On Duty'};
}
function fixture() {
  const state={activeDriverId:driverId,teamDrivers:[{id:driverId,name:'Primary QA'}],
    driverProfile:{name:'Primary QA'},driver:{name:'Primary QA',truck:'TEST'},homeTerminalTimeZone:'America/New_York',
    view:'day',activeDay:third,sheet:null,selectMode:false,currentStatus:'OFF',liveNonDrivingDuty:null,
    routeLegsByDay:{},logbookEditHistoryByDay:{},formByDay:{},signatureByDay:{},certifyStatus:{},eventsByDay:{
      [first]:[live(first,'ON',0,1020),live(first,'SB',1020,1021)],
      [second]:[live(second,'ON',180,960),live(second,'SB',960,961)],
      [third]:[live(third,'ON',180,1440)]}};
  for(const day of [first,second,third]) {
    const content=certificationContent(state,day);
    state.signatureByDay[day]={signed:true,driverName:'Primary QA',signedAt:now.getTime()-300000,
      certifiedContent:content,certifiedFingerprint:officerSignedFingerprint(content),
      certificationContext:{version:1,form:content.form,homeTimezone:content.homeTimezone}};
    state.certifyStatus[day]='Certified';
  }
  return state;
}

test('bulk review opens read-only and confirms only selected intervals; reapplying the old review adds nothing',()=>{
  const state=fixture(), original=structuredClone(state);
  const destination=parseDutyReviewFragment('#review-log-gaps');
  const review=openDutyReview(state,destination,now);
  assert.equal(review.view,'dutyGapReview');
  assert.deepEqual(review.eventsByDay,original.eventsByDay);
  assert.deepEqual(review.signatureByDay,original.signatureByDay);
  const plan=planHistoryRepair(review,now);
  const before=structuredClone(review);
  const selected=plan.candidates.filter(row=>
    (row.day===first && row.startMin===1021 && row.endMin===1440) ||
    (row.day===second && row.startMin===0 && row.endMin===180));
  assert.equal(selected.length,2);
  assert.ok(selected.every(row=>row.status==='SB'));
  assert.deepEqual(review,before);
  const ids=selected.map(c=>c.id);
  const done=applyHistoryRepair(review,plan,now,ids);
  assert.equal(done.ok,true,done.reason);
  assert.deepEqual([...done.days].sort(),[first,second]);
  for (const day of [first,second,third]) {
    const old=original.eventsByDay[day], rows=done.state.eventsByDay[day];
    assert.deepEqual(rows.filter(e=>old.some(origin=>origin.id===e.id)),old);
    const added=rows.filter(e=>!old.some(origin=>origin.id===e.id));
    assert.deepEqual(added.map(e=>[e.status,e.startMin,e.endMin]),selected.filter(c=>c.day===day).map(c=>[c.status,c.startMin,c.endMin]));
    const archived=done.state.signatureByDay[day], prior=original.signatureByDay[day];
    assert.deepEqual(archived.certifiedContent,prior.certifiedContent);
    assert.equal(archived.certifiedFingerprint,prior.certifiedFingerprint);
    assert.equal(archived.signedAt,prior.signedAt);
    assert.equal(done.state.certifyStatus[day],day===third?'Certified':'Needs Recertification');
  }
  const replay=applyHistoryRepair(done.state,plan,now,ids);
  assert.equal(replay.state,done.state);
  assert.deepEqual(state,original);
});
