import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {advanceOpenDuty,retainOpenDrivingAtMidnight} from '../../source/src/core/timeline/openDutyContinuity.js';
import {getHomeTerminalTimeZone,homeTerminalDayKey,homeTerminalMinute} from '../../source/src/core/time/homeTerminalTime.js';
import {preserveRecordedDays} from '../../source/src/modules/logbook/public-api.js';
import {createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';

const app=readFileSync(new URL('../../source/src/app/App.jsx',import.meta.url),'utf8');
const first='2026-09-30',second='2026-10-01',third='2026-10-02',fourth='2026-10-03';
const row=(status='SB',startMin=1036,endMin=1066,extra={})=>({id:'edge',source:'live_status',status,startMin,endMin,city:'Example',state:'PA',...extra});
function book(status='SB',extra={}) {
  const marker={status,eventId:'edge'};
  return {activeDriverId:'primary',currentStatus:status,currentReason:'Logged',homeTerminalTimeZone:'America/New_York',
    activeDay:first,view:'day',eventsByDay:{[first]:[row(status)]},signatureByDay:{},certifyStatus:{},
    ...(status==='D'?{manualDrivingSession:{...marker,startDay:first,active:true}}:{liveNonDrivingDuty:{...marker,day:first}}),...extra};
}
function next(s,today,minute){return advanceOpenDuty(s,{today,minute});}
function compiledFunction(start,end,name,deps) {
  const from=app.indexOf(start),to=app.indexOf(end,from+start.length);
  assert.ok(from>=0 && to>from,name+' in materialized App');
  return Function(...Object.keys(deps),app.slice(from,to)+'\nreturn '+name+';')(...Object.values(deps));
}
const clock=compiledFunction('function dutyClockForState(', 'function reconcileCurrentManualDrivingContinuity(', 'dutyClockForState',
  {localDayKey:homeTerminalDayKey,homeTerminalMinute,getHomeTerminalTimeZone});
async function boot(state,at) {
  class FixedDate extends Date { constructor(...args) {super(...(args.length?args:[at]));} }
  // This fixture runs both before and after the driver-zone installer.
  const zone=app.includes('const saved = resolveDriverZone(stored);')
    ? await import('../../source/src/core/time/driverZone.js') : null;
  const load=compiledFunction('async function loadInitial()', 'function sorted(', 'loadInitial',{
    resolveDriverZone:s=>zone.resolveDriverZone(s,new FixedDate()),
    Date:FixedDate,loadAppSnapshot:async()=>state,APP_STATE_KEY:'test',loadInspectionDaySnapshots:async()=>({}),
    mergeDurableInspectionSnapshots:s=>s,recoverSuspiciousTodayState:async s=>s,
    defaultInitialState:()=>{throw Error('unexpected reset');},advanceOpenDuty,dutyClockForState:clock,preserveRecordedDays,
    applyUserConfirmedHubbardSleeperStopRepair:s=>s,normalizeState:s=>s,
  });
  return load();
}
for(const status of ['SB','OFF','ON','D']) {
  test(status+' holds through a suspended app and multiple midnights, through elapsed minutes only', async()=>{
    const original=book(status);
    const reopened=await boot(original,'2026-10-03T05:24:00Z');
    assert.equal(original.eventsByDay[first][0].endMin,1066);
    assert.deepEqual(Object.keys(reopened.eventsByDay),[first,second,third,fourth]);
    for(const d of [first,second,third,fourth]){
      const [r]=reopened.eventsByDay[d];
      assert.equal(r.status,status);
      assert.equal(r.startMin,d===first?1036:0);
      assert.equal(r.endMin,d===fourth?84:1440);
    }
    assert.equal(next(reopened,fourth,84),reopened);
    const again=await boot(reopened,'2026-10-03T05:24:00Z');
    assert.deepEqual(again.eventsByDay,reopened.eventsByDay);
    assert.equal(next(again,fourth,70),again,'device clock rollback cannot truncate the recorded tail');
    assert.equal(next(again,fourth,90).eventsByDay[fourth][0].endMin,90);
  });
}
test('reconciles backdated live SB only after its recorded start; preserves a later stop and one-minute original',()=>{
  const pretrip=row('ON',225,241,{id:'pretrip'});
  const s=book('SB',{eventsByDay:{[first]:[row('SB',766,767)],[second]:[pretrip]}});
  const out=next(s,second,290);
  assert.deepEqual(out.eventsByDay[first],[row('SB',766,1440)]);
  assert.deepEqual(out.eventsByDay[second].map(r=>[r.status,r.startMin,r.endMin]),[['SB',0,225],['ON',225,241]]);
  assert.equal(out.eventsByDay[second][1],pretrip);
  assert.equal(out.liveNonDrivingDuty,null);
  assert.equal(next(out,third,20),out);
});
test('backdated change ends at stored next transition even within its first day',()=>{
  const stop=row('ON',1190,1191,{id:'on'});
  const s=book('SB',{eventsByDay:{[first]:[row(),stop]}});
  const out=next(s,third,120);
  assert.deepEqual(out.eventsByDay[first],[row('SB',1036,1190),stop]);
  assert.equal(out.eventsByDay[second],undefined);
});
test('an owned cursor cannot propagate other events, data or duplicate accounting',()=>{
  const source=row('D',1280,1290,{distanceMiles:252,odometer:32001,bol:'Example',lat:12,shippingDocs:'Test',routeLegId:'demo'});
  const s=book('D',{eventsByDay:{[first]:[source]}});
  const out=next(s,third,13);
  const newRow=out.eventsByDay[third][0];
  for(const property of ['distanceMiles','odometer','bol','lat','shippingDocs','routeLegId']) assert.equal(newRow[property],undefined);
  assert.equal(newRow.city,'Example');
  assert.equal(newRow.locationSource,'prior_status');
  assert.equal(newRow.crossMidnightFromEventId,out.eventsByDay[second][0].id);
  assert.equal(newRow.id,'duty_cont_primary_edge_'+third);
  const pc=book('OFF',{eventsByDay:{[first]:[row('OFF',765,767,{specialMode:'personal_conveyance'})]}});
  assert.equal(next(pc,second,1).eventsByDay[second][0].specialMode,'personal_conveyance');
});
test('signed days are immutable; an incomplete signed row, untrusted signature or later signed day is a fence',()=>{
  const s=book();
  s.signatureByDay[first]={signed:true,certifiedContent:{day:first,events:[row()]}};
  s.certifyStatus[first]='Certified';
  assert.equal(next(s,third,12),s);
  const mid=book('SB',{signatureByDay:{[second]:{signed:true}},certifyStatus:{[second]:'Certified'}});
  const out=next(mid,third,4);
  assert.equal(out.eventsByDay[first][0].endMin,1440);
  assert.equal(out.eventsByDay[second],undefined);
  assert.equal(out.eventsByDay[third],undefined);
  const open=book('SB',{signatureByDay:{[first]:{signed:false}}});
  assert.equal(next(open,first,1070).eventsByDay[first][0].endMin,1070);
});
test('frozen completion at midnight may be followed without changing a certified day',()=>{
  const s=book('SB',{eventsByDay:{[first]:[row('SB',0,1440)]}});
  s.signatureByDay[first]=createCertificationRecord(s,first,{now:Date.parse('2026-10-02T04:02:00Z')});
  s.certifyStatus[first]='Certified';
  const out=next(s,second,20);
  assert.equal(out.eventsByDay[first],s.eventsByDay[first]);
  assert.equal(out.signatureByDay,s.signatureByDay);
  assert.equal(out.eventsByDay[second][0].endMin,20);
  for (const corrupt of [
    sig=>({...sig,certifiedFingerprint:''}),
    sig=>({...sig,certifiedFingerprint:'rods-110.1.0-00000000'}),
    sig=>({...sig,certifiedContent:{...sig.certifiedContent,homeTimezone:'missing'}}),
  ]) {
    const broken={...s,signatureByDay:{[first]:corrupt(s.signatureByDay[first])}};
    assert.equal(next(broken,second,20),broken);
  }
});
test('no placeholder for midnight; keep confirmed open D despite legacy normalizer OFF default',async()=>{
  const s=book('D');
  const midnight=await boot(s,'2026-10-01T04:00:00Z');
  assert.deepEqual(Object.keys(midnight.eventsByDay),[first]);
  assert.equal(midnight.eventsByDay[first][0].endMin,1440);
  const reset={...midnight,currentStatus:'OFF',manualDrivingSession:{...midnight.manualDrivingSession,active:false}};
  assert.equal(retainOpenDrivingAtMidnight(midnight,reset,{today:second,minute:0}).manualDrivingSession.active,true);
  assert.equal(retainOpenDrivingAtMidnight({...midnight,manualDrivingSession:null},reset,{today:second,minute:0}),reset);
  assert.equal(next(midnight,second,1).eventsByDay[second][0].endMin,1);
  assert.match(app,/return retainOpenDrivingAtMidnight\(before, preserved, clock\)/);
});
test('a bare display status, an explicit end, a mismatched owner, or ambiguous events cannot materialize duty',()=>{
  const all=[
    book('D',{manualDrivingSession:null}),book('D',{manualDrivingSession:{active:false,status:'D',startDay:first,eventId:'edge'}}),
    book('SB',{liveNonDrivingDuty:null}),book('SB',{liveNonDrivingDuty:{status:'SB',day:first,eventId:'edge',driverId:'another'}}),
    book('SB',{teamLogbooksByDriverId:{another:{eventsByDay:{[first]:[row()]}}}}),
    ...[{paperLogEndV110315:true},{source:'carryover'},{displayOnly:true},{source:'manual_editor'},
      {deleted:true},{deletedAt:'2026-09-30T23:00:00Z'},{voided:true},{endMin:1030},{startMin:29.5}].map(extra=>book('SB',{eventsByDay:{[first]:[row('SB',1036,1066,extra)]}})),
    book('SB',{eventsByDay:{[first]:[row(),row('D',1050,1060,{id:'overlap'})]}}),
    book('SB',{eventsByDay:{[first]:[row(),row('SB',1100,1110)]}}),
    book('SB',{gpsTrip:{status:'active'}}),
  ];
  for(const s of all) assert.equal(next(s,second,100),s);
  assert.deepEqual(next(book(),first,1100).liveNonDrivingDuty.driverId,'primary');
});
test('midnight follows the home terminal for the persisted book',async()=>{
  const s=book('OFF',{homeTerminalTimeZone:'America/Chicago'});
  const out=await boot(s,'2026-10-01T04:59:00Z');
  assert.deepEqual(Object.keys(out.eventsByDay),[first]);
  assert.equal(out.eventsByDay[first][0].endMin,1439);
  assert.equal((await boot(out,'2026-10-01T05:01:00Z')).eventsByDay[second][0].endMin,1);
  assert.match(app,/document\.addEventListener\('visibilitychange', onVisible\);\s*window\.addEventListener\('focus', reconcile\);\s*window\.addEventListener\('pageshow', reconcile\);/);
});
