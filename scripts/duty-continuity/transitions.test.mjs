import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {activeDutyDriver,openDutyEventId} from '../../source/src/core/timeline/liveDutyOwnership.js';
import {applyLiveStatusTransition} from '../../source/src/core/timeline/liveDrivingSafety.js';
import {addTeamDriver,switchTeamDriver} from '../../source/src/core/team/teamLogbook.js';
import {applyLogbookEditorEdit,projectLogbookEvents} from '../../source/src/modules/logbook/eventEditingV110.js';
import {bundleFrom,recordsFrom,normalizeRecords} from '../../lib/owner-op-cloud/accountCoreV110455.js';
import {reviewDriverDays} from '../../lib/owner-op-cloud/logbookHandoffDays.js';

const day='2026-10-01', driver='driver_primary', at=new Date('2026-10-01T15:00:00Z');
const key=(...parts)=>JSON.stringify(parts);
const row=(id,status,startMin,endMin,extra={})=>({id,status,startMin,endMin,source:'live_status',...extra});
const event=row('sleeper','SB',250,280);
const marker={eventId:event.id,status:event.status,day};
const book=(list=[event])=>({
  activeDay:day, activeDriverId:driver,currentStatus:'SB',currentReason:'Sleeper',homeTerminalTimeZone:'America/New_York',
  teamDrivers:[{id:driver,name:'Driver A'}],liveNonDrivingDuty:{...marker,driverId:driver},
  eventsByDay:{[day]:list},certifyStatus:{},routeLegsByDay:{},
});
const simplify=rows=>rows.map(({id,startMin,endMin})=>[id,startMin,endMin]);
const app=fs.readFileSync(new URL('../../source/src/app/App.jsx',import.meta.url),'utf8');

test('transition closes a real open status at the exact next change and retains every earlier boundary',()=>{
  const s=book([row('first','OFF',0,120,{paperLogEndV110315:true}),row('second','OFF',120,250),event]);
  assert.equal(openDutyEventId(s,day),'sleeper');
  assert.deepEqual(simplify(applyLiveStatusTransition(s.eventsByDay[day],row('now','ON',337,338),openDutyEventId(s,day))),
    [['first',0,120],['second',120,250],['sleeper',250,337],['now',337,338]]);
  assert.equal(s.eventsByDay[day][2].endMin,280);
});

test('closed, imported, ambiguous, signed, and another driver’s records do not bridge gaps',()=>{
  for (const state of [
    {...book(),liveNonDrivingDuty:null}, {...book(),liveNonDrivingDuty:{...marker,driverId:'B'}},
    book([{...event,paperLogEndV110315:true}]),book([{...event,source:'import'}]),
    book([{...event,syntheticCoverage:true}]),book([event,{...event}]),
    {...book(),liveNonDrivingDuty:marker,teamLogbooksByDriverId:{other:{eventsByDay:{[day]:[event]}}}},
    book([row('overlap','ON',200,255),event]), {...book(),signatureByDay:{[day]:{signed:true}}},
  ]) assert.equal(openDutyEventId(state,day),null);
  const orphan = book();
  delete orphan.liveNonDrivingDuty;
  for (const s of [orphan,{...orphan,liveNonDrivingDuty:null}]) {
    assert.equal(projectLogbookEvents(s,day,at).at(-1).isLive,undefined);
    assert.equal(projectLogbookEvents(s,day,at).at(-1).endMin,280);
    const changed = applyLogbookEditorEdit(s,{day,id:event.id,patch:{status:'OFF'}},at);
    assert.ok(changed.ok,changed.error);
    assert.equal(openDutyEventId(changed.state,day),null);
  }
  for (const start of [280,300]) {
    const closed={...event,paperLogEndV110315:true};
    const rows=applyLiveStatusTransition([closed],row('again','SB',start,start+1),null);
    assert.deepEqual(simplify(rows),[['sleeper',250,280],['again',start,start+1]]);
    assert.equal(rows[0].paperLogEndV110315,true);
  }
});

test('team switching isolates both markers and retains them through serialization and account transfer',()=>{
  let state=addTeamDriver(book(),'Driver B',day);
  const other=state.teamDrivers.at(-1).id;
  state=switchTeamDriver(state,other,day);
  assert.equal(state.liveNonDrivingDuty,null);
  const bEvent=row('off','OFF',100,130);
  state={...state,currentStatus:'OFF',eventsByDay:{[day]:[bEvent]},liveNonDrivingDuty:{day,eventId:'off',driverId:other,status:'OFF'}};
  const a=switchTeamDriver(JSON.parse(JSON.stringify(state)),driver,day);
  assert.equal(openDutyEventId(a,day),'sleeper');
  const records=recordsFrom({state:a});
  assert.equal(records[key('state','liveNonDrivingDuty')],undefined);
  const b=bundleFrom(records,{activeDriverId:other}).state;
  assert.equal(openDutyEventId(b,day),'off');
  assert.equal(openDutyEventId(switchTeamDriver(b,driver,day),day),'sleeper');
});

test('a legacy, global marker migrates only to one proven book and never supersedes a closed session',()=>{
  const state=book();
  const encoded=recordsFrom({state});
  const global=key('state','liveNonDrivingDuty'), scoped=key('book',driver,'liveNonDrivingDuty');
  delete encoded[scoped];encoded[global]=marker;
  assert.deepEqual(normalizeRecords(encoded),recordsFrom({state:{...state,liveNonDrivingDuty:marker}}));
  const restored=bundleFrom(encoded).state;
  assert.equal(restored.liveNonDrivingDuty.driverId,driver);
  assert.equal(openDutyEventId(restored,day),'sleeper');
  assert.equal(normalizeRecords({...encoded,[scoped]:null})[scoped],null);
  const ambiguous={...encoded,[key('day','B',day)]:{eventsByDay:[event]},[key('book','B','currentStatus')]:'ON'};
  assert.equal(normalizeRecords(ambiguous)[scoped],undefined);
  assert.equal(normalizeRecords({...encoded,[key('day',driver,day)]:{eventsByDay:[{...event,paperLogEndV110315:true}]}})[scoped],undefined);
});

test('handoff reviews different live session pointers together with a conflicting day',()=>{
  const dayKey=key('day',driver,day), scoped=key('book',driver,'liveNonDrivingDuty');
  const local={[dayKey]:{eventsByDay:[event]},[scoped]:marker};
  const remote={[dayKey]:{eventsByDay:[{...event,endMin:350}]},[scoped]:null};
  const result=reviewDriverDays({records:remote,conflicts:[]},local,remote,{},true);
  assert.deepEqual(result.conflicts.map(c=>c.key).sort(),[dayKey,scoped].sort());
  assert.deepEqual(result.records[scoped],marker);
});

test('editing an open midnight continuation transfers status-only edits and retires explicitly ended sessions',()=>{
  const s=book([{...event,source:'live_duty_continuation'}]);
  assert.equal(projectLogbookEvents(s,day,at).at(-1).isLive,true);
  const currentMinute=660; // 11:00 AM at the home terminal.
  const end=applyLogbookEditorEdit(s,{day,id:event.id,patch:{endMin:currentMinute}},at);
  assert.ok(end.ok,end.error);
  assert.equal(end.events.at(-1).endMin,currentMinute);
  assert.equal(end.events.at(-1).paperLogEndV110315,true);
  assert.equal(end.state.liveNonDrivingDuty,null);
  assert.equal(openDutyEventId(end.state,day),null);
  const driving=applyLogbookEditorEdit(s,{day,id:event.id,patch:{status:'D'}},at);
  assert.ok(driving.ok,driving.error);
  assert.equal(driving.state.currentStatus,'D');
  assert.equal(openDutyEventId(driving.state,day),event.id);
  assert.equal(driving.state.liveNonDrivingDuty,null);
  const off=applyLogbookEditorEdit(driving.state,{day,id:event.id,patch:{status:'OFF'}},at);
  assert.ok(off.ok,off.error);
  assert.equal(off.state.manualDrivingSession.active,false);
  assert.equal(off.state.liveNonDrivingDuty.status,'OFF');
  assert.equal(openDutyEventId(off.state,day),event.id);
});

test('Undo restores the exact session and cannot load another driver’s history',()=>{
  const fn=app.slice(app.indexOf('function undoableStateSnapshot('),app.indexOf('function undoDataFingerprint('));
  const before=book(), changed={...before,liveNonDrivingDuty:null,currentStatus:'ON',eventsByDay:{[day]:[row('on','ON',281,282)]}};
  const snap=vm.runInNewContext(fn+';undoableStateSnapshot(state)',{state:before,activeDutyDriver});
  assert.equal(openDutyEventId({...changed,...snap},day),'sleeper');
  assert.equal(snap.activeDriverId,driver);
  assert.ok(app.includes('previous.activeDriverId !== activeDutyDriver(state)'));
  assert.ok(app.includes('undoPreviousStateRef.current.activeDriverId !== nextUndoSnapshot.activeDriverId'));
  assert.ok(app.includes('applyLiveStatusTransition(existing, ev, openDutyEventId(base, day))'));
});

// The legacy Driving and mileage fixtures must model the actual owned live
// session, rather than treating a historical source label as authorization.
test('only an owned open Driving session projects to Now; orphan, signed and foreign rows remain exact',()=>{
  const drive=row('drive','D',250,280);
  const state={...book([drive]),currentStatus:'D',liveNonDrivingDuty:null,
    manualDrivingSession:{active:true,status:'D',eventId:'drive',startDay:day,driverId:driver}};
  const before=structuredClone(state);
  assert.equal(openDutyEventId(state,day),'drive');
  const projected=projectLogbookEvents(state,day,at).at(-1);
  assert.equal(projected.endMin,660);
  assert.equal(projected.isLive,true);
  assert.deepEqual(state,before);
  for(const invalid of [
    {...state,manualDrivingSession:null},
    {...state,manualDrivingSession:{...state.manualDrivingSession,active:false}},
    {...state,manualDrivingSession:{...state.manualDrivingSession,driverId:'other_driver'}},
    {...state,manualDrivingSession:{...state.manualDrivingSession,eventId:'unrelated'}},
    {...state,signatureByDay:{[day]:{signed:true}}},
    {...state,eventsByDay:{[day]:[{...drive,paperLogEndV110315:true}]}},
  ]){
    const original=structuredClone(invalid);
    assert.equal(openDutyEventId(invalid,day),null);
    const exact=projectLogbookEvents(invalid,day,at).at(-1);
    assert.equal(exact.endMin,280);
    assert.equal(exact.isLive,undefined);
    assert.deepEqual(invalid,original);
  }
});
