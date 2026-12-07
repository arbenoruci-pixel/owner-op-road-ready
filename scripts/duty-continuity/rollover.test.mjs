import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {advanceOpenDuty,getOpenDutyAnchor,preserveLiveTail} from '../../source/src/core/timeline/openDutyContinuity.js';
import {openDutyEventId} from '../../source/src/core/timeline/liveDutyOwnership.js';
import {normalizeLogEvents} from '../../source/src/core/timeline/timelineEngine.js';
import {applyLiveStatusTransition} from '../../source/src/core/timeline/liveDrivingSafety.js';
import {applyLogbookEditorEdit} from '../../source/src/modules/logbook/eventEditingV110.js';
import {repairLogIntegrityV1051} from '../../source/src/modules/logbook/logIntegrityV1051.js';
import {preserveRecordedDays} from '../../source/src/modules/logbook/public-api.js';

const first='2026-12-04',day='2026-12-05',next='2026-12-06',later='2026-12-07',driverId='primary';
const reload=s=>JSON.parse(JSON.stringify(s));
const tick=(s,today,minute)=>advanceOpenDuty(reload(s),{today,minute});
const live=(status,id='live_1000',startMin=667,endMin=833)=>({id,status,startMin,endMin,source:'live_status',city:'Example',state:'IL'});
function stateFor(row,d=day) {
  const {status,eventId=row.id}=row, token={status,eventId,driverId};
  return {activeDriverId:driverId,activeDay:d,view:'day',currentStatus:status,homeTerminalTimeZone:'America/Chicago',
    eventsByDay:{[d]:[row]},signatureByDay:{},certifyStatus:{},logbookEditHistoryByDay:{},
    ...(status==='D'?{manualDrivingSession:{...token,startDay:d,active:true}}:{liveNonDrivingDuty:{...token,day:d}})};
}
function legacy(status='OFF') {
  const before=live(status),parent={...before,endMin:1440,paperLogEndV110315:true};
  const current={...parent,id:'live_duty_'+parent.id+'_'+day,startMin:0,endMin:833,source:'live_duty_continuation'};
  if(status==='OFF')Object.assign(current,{source:'off_duty_midnight_continuation',logIntegrityVersion:'105.1.0',
    crossMidnightFromDay:first,crossMidnightFromEventId:parent.id,crossMidnightContinuation:true});
  const s=stateFor(current);
  delete s.liveNonDrivingDuty.driverId;
  s.eventsByDay[first]=[parent];
  s.logbookEditHistoryByDay[first]=[{kind:'edit',targetId:parent.id,beforeEvents:[before],afterEvents:[parent]}];
  return s;
}
for(const status of ['OFF','SB','ON'])test(status+' old midnight clone inherits yesterday’s end but continues past 1:53 PM',()=>{
  const s=legacy(status), original=reload(s);
  for(const resumed of [tick(s,next,45),tick(tick(s,day,900),next,45)]) {
    assert.deepEqual(resumed.eventsByDay[first],original.eventsByDay[first]);
    assert.equal(resumed.eventsByDay[day][0].endMin,1440);
    assert.equal(resumed.eventsByDay[day][0].paperLogEndV110315,undefined);
    assert.deepEqual(resumed.eventsByDay[next].map(r=>[r.startMin,r.endMin,r.status]),[[0,45,status]]);
    assert.ok(openDutyEventId(resumed,next));
    assert.deepEqual(tick(resumed,next,45),resumed);
  }
  assert.deepEqual(s,original);
});
test('legacy recovery requires the original edit trail and a single, unaltered active copy',()=>{
  for (const change of [
    s=>delete s.logbookEditHistoryByDay[first],s=>s.logbookEditHistoryByDay[day]=[{kind:'edit'}],
    s=>s.eventsByDay[day][0].driverId='other',s=>s.eventsByDay[first][0].driverId='other',
    s=>s.liveNonDrivingDuty=null,s=>s.liveNonDrivingDuty.driverId='other',s=>s.currentStatus='D',
    s=>s.eventsByDay[day][0].manualEnd=true,s=>s.eventsByDay[day][0].crossMidnightFromEventId='other',
    s=>s.eventsByDay[day].push(live('ON','stop',833,870)),s=>s.eventsByDay[next]=[live('SB','stop',0,30)],
    s=>s.signatureByDay[day]={signed:true},s=>s.certifyStatus[next]='Certified',s=>s.gpsTrip={status:'active'},
    s=>s.teamLogbooksByDriverId={other:{eventsByDay:s.eventsByDay}},
  ]) {
    const s=legacy();change(s);
    assert.equal(advanceOpenDuty(s,{today:next,minute:45}),s,change.toString());
  }
});
for(const status of ['OFF','SB','D','ON']){
  test(status+' live Edit through midnight stays open, rolls forward, then meets next status',()=>{
    const row=live(status), s=stateFor(row);
    const saved=applyLogbookEditorEdit(s,{id:row.id,day,patch:{endMin:1440},expected:row,expectedRows:[row],editDriverId:driverId},new Date(day+'T19:53:00Z'));
    assert.ok(saved.ok,saved.error);
    assert.equal(saved.state.eventsByDay[day][0].endMin,833,'no future minutes');
    const atMidnight=tick(saved.state,next,0);
    assert.equal(atMidnight.eventsByDay[day][0].endMin,1440);
    assert.equal(atMidnight.eventsByDay[next],undefined);
    const s2=tick(atMidnight,next,1), s3=tick(s2,later,45);
    assert.equal(s3.activeDay,later);
    assert.equal(s3.eventsByDay[next].length,1);
    assert.equal(s3.eventsByDay[next][0].endMin,1440);
    assert.deepEqual(s3.eventsByDay[later].map(r=>[r.status,r.startMin,r.endMin]),[[status,0,45]]);
    const incoming=live(status==='ON'?'SB':'ON','new-status',57,58);
    const changed=applyLiveStatusTransition(s3.eventsByDay[later],incoming,openDutyEventId(s3,later));
    assert.deepEqual(changed.map(r=>[r.status,r.startMin,r.endMin]),[[status,0,57],[incoming.status,57,58]]);
    assert.equal(tick({...s,sheet:{type:'edit'}},next,5).activeDay,day);
    assert.equal(tick({...s,activeDay:first},next,5).activeDay,first);
  });
  test(status+' restarting with touching statuses keeps both identities and one active tail',()=>{
    const row=live(status,'active',833,834),s=stateFor(row);
    const earlier={...live(status,'earlier',0,833),paperLogEndV110315:true};
    s.eventsByDay[day].unshift(earlier);
    const merged=normalizeLogEvents(s.eventsByDay[day]);
    const proposal=repairLogIntegrityV1051({...reload(s),eventsByDay:{[day]:merged}});
    const result=preserveLiveTail(s,preserveRecordedDays(s,proposal,day),day);
    assert.equal(getOpenDutyAnchor(result)?.row.id,'active');
    const out=tick(result,next,60);
    assert.deepEqual(out.eventsByDay[day].map(r=>[r.id,r.endMin]),[['earlier',833],['active',1440]]);
    assert.equal(out.eventsByDay[next][0].status,status);
    assert.equal(preserveLiveTail(s,{...proposal,activeDriverId:'other'},day).activeDriverId,'other');
  });
}
test('restart runs the live identity check after signed day preservation',()=>{
  const app=readFileSync(new URL('../../source/src/app/App.jsx',import.meta.url),'utf8');
  assert.match(app,/const preserved = preserveLiveTail\(before, normalized, clock.today\)/);
});
