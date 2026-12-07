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
const edit=(state,patch={endMin:1440})=>({day,id:row.id,editDriverId:state.activeDriverId,expected:structuredClone(state.eventsByDay[day][0]),
  expectedRows:structuredClone(state.eventsByDay[day]),patch});

for(const status of ['OFF','D','SB','ON']) for(const edge of ['end','start']) test(status+' '+edge+' extends through missing time with one driver Save',()=>{
  const first={...row,status,...(edge==='start'?{startMin:833,endMin:1440}:{})};
  const state=book([first]),original=structuredClone(state),command=edit(state,edge==='start'?{startMin:0}:{endMin:1440});
  const draft=preview(state,command,at),result=save(state,command,at);
  assert.ok(draft.ok,draft.error);assert.ok(result.ok,result.error);
  assert.deepEqual(result.events,draft.events);
  assert.deepEqual(result.events,[{...first,startMin:0,endMin:1440}]);
  assert.deepEqual(completedDayCoverage(result.state,day).gaps,[]);
  const history=result.state.logbookEditHistoryByDay[day].at(-1);
  assert.deepEqual(history.paperChanges,[{startMin:edge==='start'?0:833,endMin:edge==='start'?833:1440,kind:'assigned'}]);
  assert.deepEqual(history.beforeEvents,[first]);
  assert.equal(result.state.currentStatus,'ON');
  assert.equal(save(result.state,command,at).ok,false);
  assert.deepEqual(state,original);
});
test('the driver, original row, day and full snapshot must still match on Save',()=>{
  const state=book(),command=edit(state);
  for(const change of [{editDriverId:'other'},{day:'2026-12-04'},{id:'other'},{expectedRows:undefined},{expected:undefined},
    {expected:{...row,endMin:834}},{patch:{endMin:-1}},{patch:{endMin:1500}},{patch:{status:'invalid'}}]) {
    assert.equal(save(state,{...command,...change},at).ok,false,JSON.stringify(change));
  }
  assert.equal(save({...state,activeDriverId:'other'},command,at).ok,false);
  assert.equal(save(state,command,new Date('2026-12-05T21:00:00Z')).ok,false);
  const changed=book([row,{...row,id:'later',status:'D',startMin:1000,endMin:1200}]);
  assert.equal(save(changed,command,at).ok,false);
  assert.equal(save(state,{...command,editDriverId:undefined},at).ok,false);
});
test('the driver can edit status and both times together and see unrecorded time without an Insert detour',()=>{
  const later={id:'activity',status:'D',startMin:900,endMin:1100,source:'manual'};
  const state=book([row,later]),command=edit(state,{status:'SB',startMin:60,endMin:900});
  const result=save(state,command,at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.events,[{...row,status:'SB',startMin:60,endMin:900},later]);
  assert.deepEqual(completedDayCoverage(result.state,day).gaps,[{startMin:0,endMin:60},{startMin:1100,endMin:1440}]);
  assert.deepEqual(result.paperChanges,[{startMin:0,endMin:60,kind:'unrecorded'},{startMin:833,endMin:900,kind:'assigned'}]);
});
test('a live tick during Edit preserves the new endpoint but competing edits stop Save',()=>{
  const event={...row,id:row.id,source:'live_status',paperLogEndV110315:false,startMin:460,endMin:550};
  const s={...book([event]),currentStatus:'OFF',liveNonDrivingDuty:{day,eventId:event.id,status:'OFF',driverId:'driver'}};
  const before=edit(s,{startMin:451});
  const now=new Date(day+'T15:12:00Z');
  const evolved={...s,eventsByDay:{[day]:[{...event,endMin:552}]}};
  const result=save(evolved,before,now);
  assert.ok(result.ok,result.error);
  assert.equal(result.events[0].endMin,552);
  assert.equal(result.events[0].startMin,451);
  evolved.eventsByDay[day][0].note='other edit';
  assert.equal(save(evolved,before,now).ok,false);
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

test('stretch OFF over ON, including the whole ON interval, without touching the earlier drive or signed day',()=>{
  const prior='2026-12-04';
  const drive={id:'drive',status:'D',startMin:0,endMin:600,source:'manual'};
  const work={id:'work',status:'ON',startMin:600,endMin:833,source:'manual'};
  const off={...row,startMin:833,endMin:1440};
  const state=book([drive,work,off]);
  state.eventsByDay[prior]=[{...row,id:'history',endMin:1440}];
  state.signatureByDay[prior]={signed:true,certifiedFingerprint:'preserve'};
  const original=structuredClone(state);
  for (const startMin of [720,600]) {
    const command={...edit(state,{startMin}),expected:off};
    const result=save(state,command,at);
    assert.ok(result.ok,result.error);
    assert.deepEqual(result.events,[drive,...(startMin===600?[]:[{...work,endMin:startMin}]),{...off,startMin}]);
    assert.deepEqual(result.events,preview(state,command,at).events);
    assert.deepEqual(result.state.logbookEditHistoryByDay[day][0].beforeEvents,original.eventsByDay[day]);
    assert.deepEqual(result.state.eventsByDay[prior],original.eventsByDay[prior]);
    assert.deepEqual(result.state.signatureByDay,original.signatureByDay);
    assert.deepEqual(completedDayCoverage(result.state,day).gaps,[]);
    assert.deepEqual(state,original);
  }
});
