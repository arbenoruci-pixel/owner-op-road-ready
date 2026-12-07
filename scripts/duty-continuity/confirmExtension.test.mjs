import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyLogbookEditorEdit as save,previewLogbookEditorOverride as preview} from '../../source/src/modules/logbook/eventEditingV110.js';
import {completedDayCoverage} from '../../source/src/core/compliance/recordedCoverage.js';

const day='2026-12-05', at=new Date('2026-12-07T04:49:00Z');
const row={id:'carry',status:'OFF',startMin:0,endMin:833,source:'off_duty_midnight_continuation',
  city:'Chicago',state:'IL',paperLogEndV110315:true};
const book=(events=[row])=>({activeDay:day,activeDriverId:'driver',currentStatus:'ON',
  homeTerminalTimeZone:'America/Chicago',eventsByDay:{[day]:events},
  logbookEditHistoryByDay:{},signatureByDay:{},certifyStatus:{},routeLegsByDay:{}});
const edit=(state,endMin=1440)=>({day,id:row.id,expected:structuredClone(state.eventsByDay[day][0]),
  expectedRows:structuredClone(state.eventsByDay[day]),patch:{endMin}});

test('Edit extends 1:53 PM to midnight only after the exact missing interval is confirmed',()=>{
  const state=book(), original=structuredClone(state), command=edit(state);
  const pending=preview(state,command,at);
  assert.equal(pending.ok,false);
  assert.deepEqual(pending.extension,{day,id:row.id,driverId:'driver',status:'OFF',startMin:833,endMin:1440});
  assert.equal(save(state,command,at).ok,false);
  const confirmed={...command,confirmedExtension:pending.extension};
  const result=save(state,confirmed,at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.events,preview(state,confirmed,at).events);
  assert.deepEqual(result.events,[{...row,endMin:1440}]);
  assert.deepEqual(completedDayCoverage(result.state,day).gaps,[]);
  const history=result.state.logbookEditHistoryByDay[day].at(-1);
  assert.deepEqual(history.confirmedExtension,pending.extension);
  assert.deepEqual(history.beforeEvents,[row]);
  assert.equal(result.state.currentStatus,'ON');
  assert.equal(save(result.state,confirmed,at).ok,false);
  assert.deepEqual(state,original);
});

test('consent is scoped to the driver, day, event, status and both endpoints',()=>{
  const state=book(), command=edit(state), pending=preview(state,command,at);
  for (const change of [{day:'2026-12-06'},{driverId:'other'},{id:'other'},{status:'SB'},{startMin:832},{endMin:1439}]) {
    assert.equal(save(state,{...command,confirmedExtension:{...pending.extension,...change}},at).ok,false);
  }
  const consent={...command,confirmedExtension:pending.extension};
  assert.equal(save({...state,activeDriverId:'other'},consent,at).ok,false);
  assert.equal(save(state,consent,new Date('2026-12-05T21:00:00Z')).ok,false);
  assert.equal(save(state,{...consent,patch:{endMin:1440,status:'SB'}},at).ok,false);
  assert.equal(save(state,{...consent,expectedRows:undefined},at).ok,false);
  const changed=book([row,{...row,id:'later',status:'D',startMin:1000,endMin:1200}]);
  assert.equal(save(changed,consent,at).ok,false);
  assert.equal(preview(changed,edit(changed),at).extension,undefined);
});

test('an interior extension stops at the next event and leaves unrelated gaps untouched',()=>{
  const later={id:'activity',status:'D',startMin:900,endMin:1100,source:'manual'};
  const state=book([row,later]), command=edit(state,900);
  const {extension}=preview(state,command,at);
  assert.equal(extension.endMin,900);
  const result=save(state,{...command,confirmedExtension:extension},at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.events,[{...row,endMin:900},later]);
  assert.deepEqual(completedDayCoverage(result.state,day).gaps,[{startMin:1100,endMin:1440}]);
  const drive=book([{...row,status:'D'}]);
  assert.equal(preview(drive,edit(drive),at).extension,undefined);
});

test('opening an old closed OFF leaves its end unchanged and requires a deliberate action',async()=>{
  const {register}=await import('node:module');
  register(new URL('../test-jsx-loader.mjs',import.meta.url));
  const {default:React}=await import('react');
  const {renderToStaticMarkup}=await import('react-dom/server');
  const {default:Edit}=await import('../../source/src/modules/editor/EditEventSheet.jsx');
  const state=book(), before=structuredClone(state);
  const html=renderToStaticMarkup(React.createElement(Edit,{event:row,events:[row],logbookContext:state}));
  assert.match(html,/aria-label="End time"[^>]*value="13:53"/);
  assert.match(html,/save-main[^>]*disabled/);
  assert.doesNotMatch(html,/Confirm OFF DUTY/);
  assert.deepEqual(state,before);
});
