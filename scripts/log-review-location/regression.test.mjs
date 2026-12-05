import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {locationWarnings,openRecordedLocation} from '../../source/src/core/compliance/recordedLocationReview.js';
import {applyLogbookEditorEdit} from '../../source/src/modules/logbook/public-api.js';

register(new URL('../test-jsx-loader.mjs',import.meta.url));
const {default:Fields}=await import('../../source/src/shared/duty/MissingLocationFields.jsx');
const day='2024-05-24', earlier='2024-05-07';
const clock={day:'2024-05-25',minute:600};
const rows=(id,status,startMin,endMin,extra={})=>({id,status,startMin,endMin,city:'Sample',state:'IL',source:'manual',...extra});
function fixture() {
  return {activeDay:day,activeDriverId:'driver-a',homeTerminalTimeZone:'America/New_York',
    eventsByDay:{
      [day]:[rows('same-id','SB',0,720,{city:'GPS',state:'unk'}), rows('good','D',720,1440)],
      [earlier]:[rows('same-id','ON',0,800,{state:''}), rows('good','OFF',800,1440)],
      '2024-05-03':[rows('old','D',0,1440,{city:''})],
      '2024-05-25':[rows('future','ON',0,1440,{state:''})]},
    sheet:null,currentStatus:'ON',selectedIds:[],logbookEditHistoryByDay:{},
    signatureByDay:{},certifyStatus:{},inspectionByDay:{},formByDay:{},routeLegsByDay:{}};
}

test('Log Check identifies each original row with date, time, status and exact missing fields',()=>{
  const state=fixture(),before=structuredClone(state);
  state.eventsByDay[day].push(...[
    {driverId:'driver-b'}, {synthetic:true}, {source:'timeline_continuity'}, {_synthetic:true},
    {displayOnly:true}, {carriedFromPreviousDay:true}, {deletedAt:'yesterday'}, {voided:true}
  ].map((flags,i)=>rows('excluded'+i,'OFF',0,1440,{city:'',...flags})));
  const alerts=locationWarnings(state,clock);
  assert.deepEqual(alerts.map(w=>w.text),[
    'May 7, 2024 · On Duty · 12:00 AM–1:20 PM · Missing state',
    'May 24, 2024 · Sleeper · 12:00 AM–12:00 PM · Missing city and state'
  ]);
  assert.deepEqual(alerts.map(w=>[w.locationTarget.day,w.locationTarget.eventId]),[[earlier,'same-id'],[day,'same-id']]);
  assert.deepEqual(state.eventsByDay[earlier],before.eventsByDay[earlier]);
});

test('a confirmed continuation uses its matching previous status; a real edit or intervening change is still reviewed',()=>{
  const state=fixture();
  const continued=rows('continued','SB',120,240,{city:'',state:'',source:'driver_confirmed_duty_continuation',
    previousEventId:'previous',previousEventDay:day});
  state.eventsByDay={[day]:[rows('previous','SB',0,120),continued,rows('change','ON',240,1440,{state:''})]};
  const ids=()=>locationWarnings(state,clock).map(w=>w.locationTarget.eventId);
  assert.deepEqual(ids(),['change']);
  continued.status='OFF';
  assert.deepEqual(ids(),['continued','change']);
  continued.status='SB';
  continued.startMin=180;
  state.eventsByDay[day].push(rows('intermediate','D',120,180));
  assert.deepEqual(ids(),['continued','change']);
  state.eventsByDay[day]=[continued,rows('genuine','ON',240,1440,{city:''})];
  state.eventsByDay['2024-05-23']=[rows('previous','SB',1300,1439)];
  Object.assign(continued,{startMin:0,previousEventDay:'2024-05-23'});
  assert.deepEqual(ids(),['genuine']);
});

test('live cutoff applies at the terminal minute and the oldest edge is half open',()=>{
  const state=fixture();
  state.eventsByDay[day]=[rows('past','ON',30,60,{city:''}),rows('cutoff','D',60,90,{state:''})];
  state.eventsByDay['2024-05-03']=[rows('expired','SB',0,60,{state:''}),rows('includes','OFF',60,90,{state:''})];
  assert.deepEqual(locationWarnings(state,{day,minute:60}).map(w=>w.locationTarget.eventId),['includes','same-id','past']);
});

test('Show opens exactly one dated raw event without changing either day, signatures or history',()=>{
  const state=fixture(),before=structuredClone(state);
  const target=locationWarnings(state,clock)[0].locationTarget;
  const opened=openRecordedLocation(state,target);
  assert.equal(opened.activeDay,earlier); assert.equal(opened.view,'day');
  assert.deepEqual(opened.sheet,{type:'edit',id:'same-id',reviewLocation:{day:earlier,driver:'driver-a',eventId:'same-id',fields:['state']}});
  assert.deepEqual(state,before);
  for (const key of ['eventsByDay','signatureByDay','certifyStatus','logbookEditHistoryByDay']) assert.equal(opened[key],state[key]);
  const original=opened.eventsByDay[earlier][0];
  const saved=applyLogbookEditorEdit(opened,{day:earlier,id:original.id,expected:structuredClone(original),
    expectedRows:structuredClone(opened.eventsByDay[earlier]),patch:{state:'OH'}},new Date('2024-05-25T14:00:00Z'));
  assert.equal(saved.ok,true,saved.error);
  assert.equal(saved.state.eventsByDay[earlier][0].state,'OH');
  assert.deepEqual(saved.state.eventsByDay[earlier].map(e=>[e.status,e.startMin,e.endMin]),opened.eventsByDay[earlier].map(e=>[e.status,e.startMin,e.endMin]));
  assert.deepEqual(saved.state.eventsByDay[day],before.eventsByDay[day]);
  assert.equal(locationWarnings({...saved.state,activeDay:day},clock).length,1);
});

test('stale time, status, driver, day or a resolved field cannot open another event',()=>{
  const build=fixture(),target=locationWarnings(build,clock)[0].locationTarget;
  for (const change of [
    s=>s.activeDriverId='driver-b', s=>s.activeDay='2024-05-25',s=>s.sheet={type:'other'},
    s=>s.eventsByDay[earlier][0].status='D', s=>s.eventsByDay[earlier][0].startMin++,
    s=>s.eventsByDay[earlier][0].state='OH', s=>s.eventsByDay[earlier][0].voided=true,
    s=>s.eventsByDay[earlier][0].driverId='driver-b',s=>s.eventsByDay[earlier].shift()
  ]) {const state=fixture();change(state);assert.equal(openRecordedLocation(state,target),state);}
});
test('duplicate or missing row IDs offer only the precise day and never open the wrong row',()=>{
  const state=fixture();
  state.eventsByDay[earlier][1].id=state.eventsByDay[earlier][0].id;
  state.eventsByDay[day][0].id='';
  for (const {locationTarget} of locationWarnings(state,clock)) {
    assert.equal(locationTarget.canEdit,false);
    const next=openRecordedLocation(state,locationTarget);
    assert.equal(next.activeDay,locationTarget.day);assert.equal(next.sheet,null);assert.equal(next.selectedEventId,null);
  }
});
test('recorded form shows the known part read-only; both absent parts can be entered',()=>{
  function render(fields) {return renderToStaticMarkup(React.createElement(Fields,{fields,city:'Lake',state:'',onCity(){},onState(){}}));}
  assert.match(render(['state']),/aria-label="City" readonly=""/);
  assert.match(render(['state']),/aria-label="State" maxLength="2"/);
  assert.doesNotMatch(render(['city','state']),/readonly/i);
});

test('only an exact gap insert with its unique receipt and true predecessor can omit a new location',()=>{
  const request='bb545a87-0eaa-4548-8421-4ca38abe90f2';
  const state=fixture();
  const makeBook=()=>{
    const origin=rows('ordinary-night','OFF',0,351);
    const continuation=rows('manual_duty_'+request,'OFF',351,490,{
      city:'',state:'',source:'coverage_fix_wizard',driverId:'driver-a',paperLogEndV110315:true,
      manualCorrectionRequest:request,previousEventId:origin.id,previousEventDay:day,nextEventId:null,nextEventDay:null});
    const book={...state,eventsByDay:{[day]:[origin,continuation]}};
    book.logbookEditHistoryByDay={[day]:[{kind:'insert',source:'authorized_manual_correction',targetId:continuation.id,
      manualCorrectionRequest:request,afterEvents:structuredClone(book.eventsByDay[day])}]};
    return book;
  };
  const book=makeBook();
  assert.deepEqual(locationWarnings(book,clock),[]);
  const edits=[
    b=>{b.logbookEditHistoryByDay={};},
    b=>{b.eventsByDay[day][0].id='different-anchor';},
    b=>{b.eventsByDay[day][0].status='D';},
    b=>{b.eventsByDay[day][0].endMin=340;},
    b=>{b.eventsByDay[day][1].manualCorrectionRequest='ordinary';},
    b=>{b.eventsByDay[day][1].city='Sample';},
    b=>{b.eventsByDay[day][1].startMin++;},
    b=>{b.eventsByDay[day][1].source='manual';},
    b=>{b.logbookEditHistoryByDay[day][0].kind='edit';},
    b=>{b.logbookEditHistoryByDay[day].push(structuredClone(b.logbookEditHistoryByDay[day][0]));},
    b=>{b.eventsByDay['2024-05-09']=[rows('duplicate-job','SB',0,75,{manualCorrectionRequest:request})];},
  ];
  for (const edit of edits) {
    const changed=makeBook();edit(changed);
    assert.equal(locationWarnings(changed,clock).length,1,edit.toString());
  }
  const ordinary=rows('ordinary-wizard','OFF',490,615,{source:'coverage_fix_wizard',city:'',state:''});
  book.eventsByDay[day].push(ordinary);
  assert.deepEqual(locationWarnings(book,clock).map(w=>w.locationTarget.eventId),[ordinary.id]);

  const previousDay='2024-05-23';
  const cross=makeBook(),[origin,continued]=cross.eventsByDay[day];
  cross.eventsByDay[previousDay]=[{...origin,startMin:1380,endMin:1439}];
  cross.eventsByDay[day]=[{...continued,previousEventDay:previousDay,startMin:0}];
  cross.logbookEditHistoryByDay[day][0].afterEvents=structuredClone(cross.eventsByDay[day]);
  assert.deepEqual(locationWarnings(cross,clock),[]);
  cross.eventsByDay[previousDay].push(rows('closer','OFF',1439,1440));
  assert.equal(locationWarnings(cross,clock).length,1);
});
