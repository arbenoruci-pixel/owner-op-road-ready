import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture, at, day} from '../recorded-coverage/fixture.mjs';
import {getSharedDutyBoundaries} from '../../source/src/modules/logbook/sharedDutyBoundary.js';

register(new URL('../test-jsx-loader.mjs',import.meta.url));
mock.timers.enable({apis:['Date'],now:at});
const {default:DayLog}=await import('../../source/src/modules/logbook/DayLogScreen.jsx');
function sample() {
  const state=fixture({signed:false});
  state.activeDriverId='driver_primary';
  state.eventsByDay[day]=[
    {id:'night',status:'SB',startMin:0,endMin:360,source:'manual'},
    {id:'inspect',status:'ON',startMin:360,endMin:390,source:'manual'},
    {id:'drive',status:'D',startMin:390,endMin:1440,source:'manual'}
  ];
  return state;
}
function render(state,editable=true) {
  return renderToStaticMarkup(React.createElement(DayLog,{state,events:[],liveCurrent:{status:'ON'},
    onSaveSharedBoundary:editable?()=>{throw Error('Rendering must never save');}:undefined}));
}
test('each real transition opens directly and the day has no global status picker',()=>{
  const state=sample(), snapshot=structuredClone(state);
  const boundaries=getSharedDutyBoundaries(state,day);
  assert.deepEqual(boundaries.map(b=>b.minute),[360,390]);
  const html=render(state);
  assert.equal((html.match(/data-duty-boundary=/g)||[]).length,2);
  assert.match(html,/role="button" aria-label="Edit time: Sleeper ends and On Duty starts at /);
  assert.doesNotMatch(html,/>Move a status change<|rr-boundary-open/);
  const selected=render({...state,selectedEventId:'inspect'});
  assert.match(selected,/Edit On Duty start · 6:00 AM/);
  assert.equal((selected.match(/rr-boundary-open/g)||[]).length,1);
  assert.deepEqual(state,snapshot);
});
test('gaps have no move handle and graph-only and bulk selection views remain independent',()=>{
  const state=sample();
  state.eventsByDay[day][1].startMin=365;
  assert.equal((render(state).match(/data-duty-boundary=/g)||[]).length,1);
  assert.doesNotMatch(render({...state,selectMode:true}),/data-duty-boundary=|>Move a status change</);
  assert.doesNotMatch(render(state,false),/data-duty-boundary=|>Move a status change</);
});
