import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectionsAfterBoundaryUndo} from '../../source/src/modules/logbook/undoInspection.js';

test('Undo reverses only the matching paired pre-trip end and keeps newer checklist entries', () => {
  const day = '2026-07-08', driver = 'synthetic-driver';
  const on = {id:'pretrip',status:'ON',startMin:360,endMin:390};
  const after = {...on,endMin:394};
  const expected = {source:'auto_on_duty_pretrip_event',sourceEventId:on.id,sourceStartMin:360,
    sourceEndMin:394,complete:true,completedAt:1783519200000,checked:['brakes','lights']};
  const current = {inspectionByDay:{[day]:expected},eventsByDay:{[day]:[after]},
    logbookEditHistoryByDay:{[day]:[{source:'shared_duty_boundary',driverId:driver,changedIds:[on.id],
      beforeEvents:[on],afterEvents:[after]}]}};
  const previous = {activeDriverId:driver,eventsByDay:{[day]:[on]}};
  const restored = inspectionsAfterBoundaryUndo(current, previous);
  assert.deepEqual(restored[day], {...expected,sourceEndMin:390});
  assert.equal(current.inspectionByDay[day].sourceEndMin,394);
  assert.equal(inspectionsAfterBoundaryUndo(current,{...previous,activeDriverId:'another-driver'}), current.inspectionByDay);
  assert.equal(inspectionsAfterBoundaryUndo(current,{...previous,eventsByDay:current.eventsByDay}),current.inspectionByDay);
  assert.equal(inspectionsAfterBoundaryUndo({...current,logbookEditHistoryByDay:{}},previous),current.inspectionByDay);
});
