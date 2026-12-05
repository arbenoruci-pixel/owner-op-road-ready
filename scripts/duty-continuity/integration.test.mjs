import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceOpenDuty} from '../../source/src/core/timeline/openDutyContinuity.js';
import {addConfirmedHistoricalGap} from '../../source/src/core/compliance/historicalGap.js';
import {applyLogbookEditorEdit} from '../../source/src/modules/logbook/eventEditingV110.js';
import {completedDayCoverage} from '../../source/src/core/compliance/recordedCoverage.js';
import {addTeamDriver, switchTeamDriver} from '../../source/src/core/team/teamLogbook.js';
import {certificationContent, certificationStatusV1032, createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';
import {officerSignedFingerprint, runOfficerSimulation} from '../../source/src/modules/smart-import/officerSimulation.js';

const first = '2026-07-08', next = '2026-07-09', later = '2026-07-11';
const past = new Date('2026-07-13T16:00:00Z');
const driverId = 'driver_primary', truck = 'QA-8';
const row = (id,status,startMin,endMin,extra={}) => ({
  id,status,startMin,endMin,source:'live_status',city:'Example',state:'PA',...extra,
});
function book(rows) {
  return {activeDriverId:driverId,teamDrivers:[{id:driverId,name:'Test Driver'}],driverProfile:{name:'Test Driver'},
    driver:{name:'Test Driver',truck},activeDay:first,homeTerminalTimeZone:'America/New_York',currentStatus:'SB',
    eventsByDay:{[first]:rows},formByDay:{[first]:{driver:'Test Driver',truck}},signatureByDay:{},certifyStatus:{},
    routeLegsByDay:{},inspectionByDay:{},gpsTrip:null,manualDrivingSession:null};
}
function runOfficer(state) {
  return runOfficerSimulation({state,driverId,truck,quarter:'2026-Q3',today:'2026-07-13',asOf:past});
}
function confirm(state,block,range,status) {
  return addConfirmedHistoricalGap(state,{day:first,block,range,status,driverId,city:'Example',state:'PA',
    note:'Driver confirmed the duration from the original trip record.'},past);
}

test('explicitly confirmed pieces of a legacy day preserve every original interval; certification and officer coverage require the entire day',()=>{
  const original=[row('pretrip','ON',225,241),row('drive1','D',241,580),row('stop','OFF',580,637),
    row('inspection','ON',637,712),row('drive2','D',712,743),row('break','OFF',743,773),
    row('drive3','D',773,1035),row('rest','SB',1035,1065)];
  const state=book(original);
  // Simulate an already retained legacy signature, not a new signing request.
  const content=certificationContent(state,first);
  state.signatureByDay[first]={signed:true,driverName:'Test Driver',signedAt:1,certifiedContent:content,
    certifiedFingerprint:officerSignedFingerprint(content),certificationContext:{version:1,form:content.form,homeTimezone:content.homeTimezone}};
  state.certifyStatus[first]='Certified';
  const before=structuredClone(state);
  const gaps=completedDayCoverage(state,first).gaps;
  assert.deepEqual(gaps,[{startMin:0,endMin:225},{startMin:1065,endMin:1440}]);
  assert.equal(runOfficer(state).checkedDays,0);
  const middle=confirm(state,gaps[1],{startMin:1125,endMin:1200},'OFF');
  assert.deepEqual(completedDayCoverage(middle,first).gaps,[gaps[0],{startMin:1065,endMin:1125},{startMin:1200,endMin:1440}]);
  assert.equal(confirm(middle,gaps[1],gaps[1],'SB'),middle,'stale original range cannot overwrite the saved partial correction');
  assert.equal(certificationStatusV1032(middle,first).changed,true);
  assert.throws(()=>createCertificationRecord(middle,first,{driverName:'Test Driver',now:past.getTime()}));
  assert.deepEqual(middle.signatureByDay[first],before.signatureByDay[first]);
  let completed=middle;
  for (const gap of completedDayCoverage(middle,first).gaps) completed=confirm(completed,gap,gap,'SB');
  assert.deepEqual(completedDayCoverage(completed,first).gaps,[]);
  assert.deepEqual(completed.eventsByDay[first].filter(e=>original.some(o=>o.id===e.id)),original);
  assert.equal(runOfficer(completed).checkedDays,0,'archived incomplete signed payload remains the officer source until confirmed');
  const resigned=createCertificationRecord(completed,first,{driverName:'Test Driver',now:past.getTime()});
  const checked={...completed,signatureByDay:{[first]:resigned},certifyStatus:{[first]:'Certified'}};
  assert.equal(certificationStatusV1032(checked,first).changed,false);
  assert.equal(runOfficer(checked).checkedDays,1);
  assert.deepEqual(state,before);
});

test('the original driver resumes witnessed rest after switching and reopening; historic and future bounds are respected',()=>{
  const state=book([row('rest','SB',0,1421)]);
  state.liveNonDrivingDuty={day:first,eventId:'rest',status:'SB',driverId};
  const team=addTeamDriver(state,'Second Tester',first);
  const secondId=team.teamDrivers.find(d=>d.name==='Second Tester').id;
  const switched=switchTeamDriver(team,secondId,first);
  assert.equal(switched.activeDriverId,secondId);
  const other=advanceOpenDuty(switched,{today:later,minute:67});
  assert.equal(other.liveNonDrivingDuty==null,true);
  assert.equal((other.eventsByDay[later]||[]).length,0);
  const back=switchTeamDriver(other,driverId,first);
  assert.equal(back.activeDriverId,driverId);
  const resumed=advanceOpenDuty(structuredClone(back),{today:later,minute:67});
  assert.deepEqual(completedDayCoverage(resumed,first).gaps,[]);
  assert.deepEqual(completedDayCoverage(resumed,next).gaps,[]);
  assert.deepEqual(completedDayCoverage(resumed,'2026-07-10').gaps,[]);
  assert.equal(resumed.eventsByDay[later].at(-1).endMin,67);
  assert.ok(resumed.eventsByDay[later].every(e=>e.status==='SB'));
  assert.equal(resumed.eventsByDay['2026-07-12'],undefined);
  assert.deepEqual(advanceOpenDuty(resumed,{today:later,minute:67}).eventsByDay,resumed.eventsByDay);
});


test('an explicit end saved in the daily editor closes the real session and survives the next startup',()=>{
  const original=book([row('my-rest','SB',400,450)]);
  original.liveNonDrivingDuty={day:first,eventId:'my-rest',status:'SB',driverId};
  const current=new Date(first+'T12:20:00Z'); // Explicit End at 8:20 AM at the home terminal.
  const result=applyLogbookEditorEdit(original,{day:first,id:'my-rest',patch:{endMin:500}},current);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.changed,true);
  const saved=structuredClone(result.state);
  assert.equal(saved.liveNonDrivingDuty,null);
  assert.equal(saved.eventsByDay[first][0].paperLogEndV110315,true);
  const reopened=advanceOpenDuty(saved,{today:later,minute:300});
  assert.equal(reopened.eventsByDay[first][0].endMin,500);
  assert.equal(reopened.eventsByDay[next],undefined);
  assert.deepEqual(completedDayCoverage(reopened,first).gaps,[{startMin:0,endMin:400},{startMin:500,endMin:1440}]);
});
