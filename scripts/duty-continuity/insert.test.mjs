import assert from 'node:assert/strict';
import test from 'node:test';
import {applyLogbookEditorInsert, previewLogbookInsertOverride, projectLogbookDutyView,
  projectLogbookEvents} from '../../source/src/modules/logbook/public-api.js';

const day = '2026-10-01', prior = '2026-09-30', next = '2026-10-02';
const later = new Date('2026-10-02T10:30:00Z');
const row = (id,status,startMin,endMin,source='live_status') => ({id,status,startMin,endMin,source});
const bounds = rows => rows.map(({status,startMin,endMin}) => [status,startMin,endMin]);
const fixture = events => ({
  activeDay:day, activeDriverId:'primary', homeTerminalTimeZone:'America/New_York',
  currentStatus:'SB', liveNonDrivingDuty:null,
  eventsByDay:{[prior]:[row('prior-rest','SB',1320,1360,'manual')],[day]:events},
});

function checkHistoricalInsert(state, event, expected) {
  const original = structuredClone(state);
  const command = {day,event,expectedRows:structuredClone(state.eventsByDay[day])};
  const preview = previewLogbookInsertOverride(state,command,later);
  const saved = applyLogbookEditorInsert(state,command,later);
  for (const result of [preview,saved]) {
    assert.equal(result.ok,true,result.error);
    assert.deepEqual(bounds(result.events),expected);
    assert.deepEqual(bounds(projectLogbookDutyView(result.state,day,later)),expected);
  }
  assert.deepEqual(state,original);
  assert.deepEqual(saved.state.eventsByDay[prior],original.eventsByDay[prior]);
  assert.deepEqual(saved.state.eventsByDay[next],original.eventsByDay[next]);
  assert.deepEqual(saved.state.signatureByDay,original.signatureByDay);
  const history = saved.state.logbookEditHistoryByDay[day].at(-1);
  assert.deepEqual(history.beforeEvents,original.eventsByDay[day]);
  assert.deepEqual(history.afterEvents,saved.events);
  assert.deepEqual(bounds(projectLogbookDutyView(JSON.parse(JSON.stringify(saved.state)),day,later)),expected);
}

test('Insert in a morning gap adds only the minutes the driver chose',()=>{
  const state = fixture([row('first','ON',225,241)]);
  checkHistoricalInsert(state,row('break','OFF',70,80),[['OFF',70,80],['ON',225,241]]);
});

test('Insert beyond a finite Sleeper leaves both sides of the new entry unrecorded',()=>{
  const state = fixture([row('rest','SB',1035,1065)]);
  checkHistoricalInsert(state,row('work','ON',1200,1210),[['SB',1035,1065],['ON',1200,1210]]);
});

test('Insert on an empty historical day records exactly the selected interval',()=>{
  checkHistoricalInsert(fixture([]),row('rest','SB',200,260),[['SB',200,260]]);
});

test('An interval overlapping a saved status replaces only overlapping minutes',()=>{
  const state = fixture([row('rest','SB',1035,1065)]);
  checkHistoricalInsert(state,row('work','ON',1050,1055),[['SB',1035,1050],['ON',1050,1055],['SB',1055,1065]]);
});

test('A driver may supply the whole missing tail without altering a retained historical signature',()=>{
  const state = fixture([row('rest','SB',1035,1065)]);
  state.signatureByDay = {[day]:{signed:true,signedAt:1,driverName:'Test driver'}};
  state.certifyStatus = {[day]:'Certified'};
  checkHistoricalInsert(state,row('confirmed','SB',1065,1440),[['SB',1035,1065],['SB',1065,1440]]);
});

test('Insert leaves a separate midnight driving link and its finite historic origin intact',()=>{
  const state = fixture([row('drive','D',1035,1065)]);
  state.eventsByDay[next] = [{...row('next-drive','D',0,50,'manual_drive_midnight_continuation'),
    crossMidnightContinuation:true,crossMidnightFromDay:day,crossMidnightFromEventId:'drive'}];
  checkHistoricalInsert(state,row('work','ON',1200,1210),[['D',1035,1065],['ON',1200,1210]]);
});

test('An owned live Sleeper still resumes after Insert on the home-terminal current day',()=>{
  const state = fixture([row('live','SB',0,1)]);
  state.liveNonDrivingDuty = {day,eventId:'live',status:'SB',driverId:'primary'};
  const at = new Date('2026-10-02T02:00:00Z'); // 22:00 on October 1 in New York.
  const result = applyLogbookEditorInsert(state,{day,event:row('break','OFF',1280,1290)},at);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.state.liveNonDrivingDuty?.eventId,'live');
  assert.deepEqual(bounds(projectLogbookEvents(result.state,day,at)),
    [['SB',0,1280],['OFF',1280,1290],['SB',1290,1320]]);
});

test('Current-day Insert disregards unowned finite statuses across days and on this day',()=>{
  const at = new Date('2026-10-01T17:00:00Z');
  for (const lastDay of [prior,'2026-09-19']) {
    const state = fixture([row('bounded','SB',420,430)]);
    state.eventsByDay[lastDay] = state.eventsByDay[prior];
    if (lastDay!==prior) delete state.eventsByDay[prior];
    delete state.liveNonDrivingDuty; // Legacy snapshots may omit the field.
    const before = structuredClone(state);
    const result = applyLogbookEditorInsert(state,{day,event:row('work','ON',70,80)},at);
    assert.equal(result.ok,true,result.error);
    assert.deepEqual(bounds(result.events),[['ON',70,80],['SB',420,430]]);
    assert.deepEqual(bounds(projectLogbookDutyView(result.state,day,at)),[['ON',70,80],['SB',420,430]]);
    assert.deepEqual(result.state.eventsByDay[lastDay],before.eventsByDay[lastDay]);
    assert.deepEqual(state,before);
  }
});

test('An open, owned Sleeper can roll over before an Insert on a newly opened day',()=>{
  const at = new Date('2026-10-01T10:00:00Z');
  const state = fixture([]);
  state.eventsByDay[prior] = [row('rest','SB',1320,1360)];
  state.liveNonDrivingDuty = {day:prior,eventId:'rest',status:'SB',driverId:'primary'};
  const command = {day,expectedRows:[],event:row('work','ON',70,80)};
  const result = applyLogbookEditorInsert(state,command,at);
  assert.equal(result.ok,true,result.error);
  assert.deepEqual(bounds(result.state.eventsByDay[prior]),[['SB',1320,1440]]);
  assert.equal(result.state.liveNonDrivingDuty?.day,day);
  assert.deepEqual(bounds(projectLogbookDutyView(result.state,day,at)),[['SB',0,70],['ON',70,80],['SB',80,360]]);
  assert.equal(state.eventsByDay[prior][0].endMin,1360);
  const stale = applyLogbookEditorInsert(result.state,command,at);
  assert.equal(stale.ok,false);
  assert.match(stale.error,/day changed/i);
});
