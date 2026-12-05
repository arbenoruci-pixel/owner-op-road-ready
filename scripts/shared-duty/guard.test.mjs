import assert from 'node:assert/strict';
import test from 'node:test';
import {dutyCoverageError} from '../../source/src/core/timeline/coverageGuard.js';
import {applyBulkShift,previewBulkShift} from '../../source/src/core/timeline/bulkShiftV110409.js';
import {
  applyLogbookEditorEdit, applyLogbookEditorInsert, previewLogbookEditorOverride,
} from '../../source/src/modules/logbook/eventEditingV110.js';

const day = '2026-07-12', today = '2026-07-15';
const at = new Date(today + 'T16:00:00Z'), driver = 'qa-driver';
const row = (id,status,startMin,endMin) => ({id,status,startMin,endMin,source:'manual'});
const full = () => [row('a','OFF',0,480),row('b','ON',480,510),row('c','D',510,1440)];
const stateFor = rows => ({
  activeDay:day, activeDriverId:driver, currentStatus:'OFF', homeTerminalTimeZone:'America/New_York',
  eventsByDay:{[day]:rows}, certifyStatus:{}, signatureByDay:{}, routeLegsByDay:{}, logbookEditHistoryByDay:{},
});
const bounds = rows => rows.map(({startMin,endMin})=>[startMin,endMin]);
function edit(state,id,patch) {
  const command={day,id,patch,expectedRows:structuredClone(state.eventsByDay[day])};
  const preview=previewLogbookEditorOverride(state,command,at);
  const saved=applyLogbookEditorEdit(state,command,at);
  assert.equal(saved.ok,preview.ok);
  assert.equal(saved.error,preview.error);
  return saved;
}
function move(state,id,delta) {
  const rows=state.eventsByDay[day];
  const preview=previewBulkShift(rows,[id],delta,{day,today});
  const saved=applyBulkShift(state,{day,today,selectedIds:[id],delta,expectedRows:structuredClone(rows),expectedDriverId:driver},at);
  if (!saved.ok) assert.equal(saved.error,preview.blockedReason);
  return saved;
}

test('ordinary Save protects both ends and permits a shared interior change',()=>{
  const state=stateFor(full()),copy=structuredClone(state);
  assert.match(edit(state,'a',{startMin:10}).error,/12:00 AM–12:10 AM.*lose its duty status/);
  assert.match(edit(state,'c',{endMin:1380}).error,/11:00 PM–midnight.*lose its duty status/);
  const saved=edit(state,'b',{startMin:490});
  assert.ok(saved.ok,saved.error);
  assert.deepEqual(bounds(saved.events),[[0,490],[490,510],[510,1440]]);
  assert.deepEqual(state,copy);
});

test('Move selected rejects edge holes and accidental assignment of old gaps on Save as in preview',()=>{
  const rows=full(),state=stateFor(rows);
  assert.match(move(state,'a',10).error,/12:00 AM–12:10 AM/);
  assert.match(move(state,'c',-10).error,/11:50 PM–midnight/);
  const broken=full();broken[0].endMin=400;
  const old=stateFor(broken),copy=structuredClone(old);
  assert.match(move(old,'b',10).error,/6:40 AM–8:00 AM was unrecorded/);
  assert.match(edit(old,'a',{endMin:450}).error,/was unrecorded/);
  assert.deepEqual(old,copy);
  assert.equal(move(state,'b',10).ok,true);
});

test('pre-existing unrelated gaps allow safe edits and explicit additions inside the gap',()=>{
  const rows=full();rows[0].startMin=100;
  const state=stateFor(rows),copy=structuredClone(state);
  const safe=edit(state,'b',{startMin:490});assert.ok(safe.ok,safe.error);
  assert.deepEqual(bounds(safe.events),[[100,490],[490,510],[510,1440]]);
  const added=applyLogbookEditorInsert(state,{day,event:row('new','SB',20,45),expectedRows:rows},at);
  assert.ok(added.ok,added.error);
  assert.deepEqual(bounds(added.events),[[20,45],[100,480],[480,510],[510,1440]]);
  assert.deepEqual(state,copy);
});

test('a matched total cannot hide a moved gap, overlap, or display-only coverage',()=>{
  const past=[row('a','ON',0,400),row('b','D',440,1440)];
  assert.match(dutyCoverageError(past,[row('a','ON',10,410),past[1]]),/12:00 AM–12:10 AM/);
  const newOverlap=[past[0],row('b','D',380,1440)];
  assert.match(dutyCoverageError(past,newOverlap),/overlapping statuses/);
  assert.equal(dutyCoverageError(newOverlap,past,{startMin:400,endMin:440}).includes('lose its duty status'),true);
  const ghost=row('x','OFF',400,440);
  for(const flag of ['displayOnly','syntheticCoverage','deleted','voided','_synthetic']) {
    const before=[...past,{...ghost,[flag]:true}];
    assert.match(dutyCoverageError(before,[...past,ghost]),/was unrecorded/);
  }
});

test('stale commands and closing an owned live event before Now cannot create elapsed gaps',()=>{
  const state=stateFor(full());
  const stale=applyLogbookEditorEdit(state,{day,id:'b',patch:{startMin:490},expectedRows:[]},at);
  assert.equal(stale.ok,false);
  const s=stateFor([row('a','ON',0,300),{...row('live','SB',300,310),source:'live_status'}]);
  s.currentStatus='SB';
  s.liveNonDrivingDuty={day,status:'SB',eventId:'live',driverId:driver};
  const clock=new Date(day+'T14:00:00Z'); // 10 AM in New York.
  const copy=structuredClone(s);
  const cut=applyLogbookEditorEdit(s,{day,id:'live',patch:{endMin:500}},clock);
  assert.equal(cut.ok,false);
  assert.match(cut.error,/8:20 AM–10:00 AM/);
  const endAtNow=applyLogbookEditorEdit(s,{day,id:'live',patch:{endMin:600}},clock);
  assert.ok(endAtNow.ok,endAtNow.error);
  assert.equal(endAtNow.state.liveNonDrivingDuty,null);
  const tombstone={...row('deleted','D',520,530),deleted:true};
  const reopened={...s,eventsByDay:{[day]:[...s.eventsByDay[day],tombstone]}};
  const cutWithDeleted=applyLogbookEditorEdit(reopened,{day,id:'live',patch:{endMin:500}},clock);
  assert.equal(cutWithDeleted.ok,false);
  assert.match(cutWithDeleted.error,/8:20 AM–10:00 AM/);
  const note=applyLogbookEditorEdit(s,{day,id:'live',patch:{note:'QA detail'}},clock);
  assert.ok(note.ok,note.error);
  assert.deepEqual(note.state.liveNonDrivingDuty,s.liveNonDrivingDuty);
  assert.deepEqual(s,copy);
});
