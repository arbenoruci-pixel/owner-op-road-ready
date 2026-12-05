import test from 'node:test';
import assert from 'node:assert/strict';
import {getSharedDutyBoundaries,previewSharedDutyBoundary,applySharedDutyBoundary} from '../../source/src/modules/logbook/sharedDutyBoundary.js';

const day='2026-07-08', next='2026-07-09', later='2026-07-10', at=new Date('2026-07-12T16:30:00Z');
const row=(id,status,startMin,endMin,extra={})=>({id,status,startMin,endMin,source:'manual',...extra});
function book(eventsByDay) {
  return {activeDriverId:'tester',homeTerminalTimeZone:'America/New_York',activeDay:day,eventsByDay};
}
const boundary=(s,minute,d=s.activeDay)=>getSharedDutyBoundaries(s,d,at).find(b=>b.minute===minute);
const command=(s,minute,targetDay,targetMinute)=>({boundary:boundary(s,minute),targetDay,targetMinute});
const shape=(s,d)=>s.eventsByDay[d].map(r=>[r.status,r.startMin,r.endMin]);
const shorthand=()=>book({[day]:[row('a','OFF',0,480),row('b','ON',480,510),row('c','D',510,1440)]});

test('one shared minute saves both observed intervals together and retains every unrelated datum',()=>{
  const s=shorthand(), copy=structuredClone(s), cmd=command(s,480,day,495);
  const preview=previewSharedDutyBoundary(s,cmd,at);
  assert.ok(preview.ok,preview.error);
  assert.deepEqual(s,copy);
  const result=applySharedDutyBoundary(s,cmd,at);
  assert.deepEqual(result.changedDays,[day]);
  assert.deepEqual(result.state.eventsByDay,preview.state.eventsByDay);
  assert.deepEqual(shape(result.state,day),[['OFF',0,495],['ON',495,510],['D',510,1440]]);
  assert.strictEqual(result.state.eventsByDay[day][2],s.eventsByDay[day][2]);
  assert.deepEqual(result.state.logbookEditHistoryByDay[day][0].beforeEvents,copy.eventsByDay[day]);
  assert.deepEqual(s,copy);
  assert.equal(applySharedDutyBoundary(s,command(s,480,day,480),at).state,s);
});

test('at midnight a new slice belongs to the adjacent day only, retaining source mileage and active owner on the other row',()=>{
  const s=book({[day]:[row('a','OFF',0,480),row('b','ON',480,1440,{manualMiles:6,shippingDocs:'BOL1'})],
    [next]:[row('c','SB',0,600),row('d','D',600,1440)]});
  s.liveNonDrivingDuty={day:next,eventId:'c',status:'SB',driverId:'tester'};
  s.signatureByDay={[day]:{signed:true,certifiedContent:{original:1}},[next]:{signed:true,certifiedContent:{original:2}}};
  s.certifyStatus={[day]:'Certified',[next]:'Certified'};
  const result=applySharedDutyBoundary(s,command(s,1440,next,15),at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.changedDays,[next]);
  assert.deepEqual(s.eventsByDay[day],result.state.eventsByDay[day]);
  assert.deepEqual(shape(result.state,next),[['ON',0,15],['SB',15,600],['D',600,1440]]);
  const newRow=result.state.eventsByDay[next][0];
  assert.equal(newRow.manualMiles,undefined);
  assert.equal(newRow.shippingDocs,undefined);
  assert.equal(newRow.crossMidnightFromEventId,'b');
  assert.equal(result.state.liveNonDrivingDuty,s.liveNonDrivingDuty);
  assert.equal(result.state.certifyStatus[day],'Certified');
  assert.equal(result.state.certifyStatus[next],'Needs Recertification');
  assert.equal(result.state.signatureByDay,s.signatureByDay);
});

test('23:30 to 00:15 moves only a proven existing cross-day chain and retains both signed originals',()=>{
  const s=book({[day]:[row('off','OFF',0,1260),row('on','ON',1260,1410),row('drive','D',1410,1440)],
    [next]:[row('carry','D',0,120,{source:'manual_drive_midnight_continuation',crossMidnightContinuation:true,
      crossMidnightFromEventId:'drive',crossMidnightFromDay:day}),row('sleep','SB',120,1440)]});
  s.signatureByDay={[day]:{signed:true},[next]:{signed:true}};
  s.certifyStatus={[day]:'Certified',[next]:'Certified'};
  const copy=structuredClone(s), cmd=command(s,1410,next,15), result=applySharedDutyBoundary(s,cmd,at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.changedDays,[day,next]);
  assert.deepEqual(shape(result.state,day),[['OFF',0,1260],['ON',1260,1440]]);
  assert.deepEqual(shape(result.state,next),[['ON',0,15],['D',15,120],['SB',120,1440]]);
  assert.deepEqual(result.state.certifyStatus,{[day]:'Needs Recertification',[next]:'Needs Recertification'});
  assert.equal(result.state.signatureByDay,s.signatureByDay);
  const first=result.state.logbookEditHistoryByDay[day][0], second=result.state.logbookEditHistoryByDay[next][0];
  assert.equal(first.transactionId,second.transactionId);
  assert.deepEqual(s,copy);
  const reverse={...result.state,activeDay:next};
  const back=applySharedDutyBoundary(reverse,command(reverse,15,day,1410),at);
  assert.ok(back.ok,back.error);
  assert.deepEqual(shape(back.state,day),shape(s,day));
  assert.deepEqual(shape(back.state,next),shape(s,next));
  const unrelated=structuredClone(s);delete unrelated.eventsByDay[next][0].crossMidnightFromEventId;
  assert.equal(applySharedDutyBoundary(unrelated,command(unrelated,1410,next,15),at).ok,false);
  for(const ref of ['liveNonDrivingDuty','manualDrivingSession','gpsTrip']){
    const changed={...s,[ref]:{startDay:day,day,eventId:'drive',status:'D',active:true,driverId:'tester'}};
    assert.equal(applySharedDutyBoundary(changed,command(changed,1410,next,15),at).ok,false,ref);
  }
  const rich=structuredClone(s);rich.eventsByDay[day][2].manualMiles=15;
  assert.equal(applySharedDutyBoundary(rich,command(rich,1410,next,15),at).ok,false);
});

test('a plain real live-status seed crosses midnight without mistaking its empty load defaults for evidence',()=>{
  const drive=row('live_drive','D',1410,1440,{source:'live_status',specialMode:'none',city:'Example',state:'OH',
    description:'',note:'Driving started',reasons:[],shippingDocs:'',loadNo:'',bol:'',destination:'',destinationState:'',
    loadDetailsExplicit:false,shippingDocsUpdatedAt:null,loadLinkId:'live_drive',lat:null,lng:null,gpsAccuracy:null,
    locationSource:'manual',droppedTrailer:'',hookedTrailer:'',manualMiles:0});
  const s=book({[day]:[row('first','ON',0,1410),drive],[next]:[
    row('carry','D',0,120,{source:'manual_drive_midnight_continuation',city:'Example',state:'OH',
      crossMidnightFromDay:day,crossMidnightFromEventId:drive.id,crossMidnightContinuation:true}),
    row('next','SB',120,1440)]});
  assert.ok(applySharedDutyBoundary(s,command(s,1410,next,15),at).ok);
  for(const patch of [{loadLinkId:'real-load'},{reasons:['Fuel']},{manualMiles:1},{bol:'D121'},{lat:0}]){
    const withEvidence=structuredClone(s);Object.assign(withEvidence.eventsByDay[day][1],patch);
    assert.equal(applySharedDutyBoundary(withEvidence,command(withEvidence,1410,next,15),at).ok,false);
  }
  const conflicting=structuredClone(s);conflicting.eventsByDay[next][0].city='Other';
  assert.equal(applySharedDutyBoundary(conflicting,command(conflicting,1410,next,15),at).ok,false);
  const linked={...s,loadInfo:{sourceEventId:'live_drive'}};
  assert.equal(applySharedDutyBoundary(linked,command(linked,1410,next,15),at).ok,false);
});

test('ordinary growth of an unrelated verified active tail preserves the sheet; any shrink or reassignment requires reopening',()=>{
  const today=new Date(day+'T16:30:00Z');
  const s=book({[day]:[row('a','OFF',0,200),row('b','ON',200,400),row('c','SB',400,500)]});
  s.currentStatus='SB';s.liveNonDrivingDuty={driverId:'tester',eventId:'c',status:'SB',day};
  const b=getSharedDutyBoundaries(s,day,today).find(i=>i.minute===200), cmd={boundary:b,targetDay:day,targetMinute:210};
  const changed=structuredClone(s);changed.eventsByDay[day][2].endMin+=2;
  assert.equal(applySharedDutyBoundary(changed,cmd,today).ok,true);
  changed.eventsByDay[day][2].endMin=499;
  assert.equal(applySharedDutyBoundary(changed,cmd,today).ok,false);
  changed.eventsByDay[day][2].endMin=502;changed.liveNonDrivingDuty=null;
  assert.equal(applySharedDutyBoundary(changed,cmd,today).ok,false);
});

test('all distinct nonempty boundary positions conserve exactly the original coverage, including old holes',()=>{
  const s=book({[day]:[row('a','SB',1200,1210),row('b','D',1210,1350),row('c','OFF',1410,1440)]});
  const b=boundary(s,1210);
  for(let m=1201;m<1350;m++) {
    const res=applySharedDutyBoundary(s,{boundary:b,targetDay:day,targetMinute:m},at);
    assert.ok(res.ok,res.error);
    assert.deepEqual(shape(res.state,day),[['SB',1200,m],['D',m,1350],['OFF',1410,1440]]);
  }
  for(const m of [0,1200,1350,1390,1440]) assert.equal(applySharedDutyBoundary(s,{boundary:b,targetDay:day,targetMinute:m},at).ok,false);
  assert.equal(boundary(s,1410),undefined);
});

test('stale day, rows, driver, route, certification or home zone require a fresh preview',()=>{
  const s=shorthand(),cmd=command(s,480,day,490);
  for(const changed of [{...s,activeDay:next},{...s,activeDriverId:'second'},{...s,homeTerminalTimeZone:'America/Chicago'},
    {...s,eventsByDay:{[day]:[...s.eventsByDay[day],row('later','OFF',600,630)]}},
    {...s,signatureByDay:{[day]:{signed:true,signedAt:42}}},
    {...s,routeLegsByDay:{[day]:[{pickupDay:day,pickupEventId:'b'}]}}])
    assert.equal(applySharedDutyBoundary(changed,cmd,at).ok,false);
});

test('same-day linked route start moves with its event; separate archived dates and inspection attestations are protected',()=>{
  const s=shorthand();
  s.routeLegsByDay={[day]:[{pickupDay:day,pickupEventId:'b',pickupMin:480,shippingDocs:'F1'}]};
  const saved=applySharedDutyBoundary(s,command(s,480,day,485),at);
  assert.ok(saved.ok,saved.error);assert.equal(saved.state.routeLegsByDay[day][0].pickupMin,485);
  const remote={...s,routeLegsByDay:{[later]:s.routeLegsByDay[day]}};
  assert.equal(applySharedDutyBoundary(remote,command(remote,480,day,485),at).ok,false);
  const inspection={...s,inspectionByDay:{[day]:{complete:true,sourceEventId:'b',sourceStartMin:480}}};
  assert.equal(applySharedDutyBoundary(inspection,command(inspection,480,day,485),at).ok,false);
});

test('adjusting the end of an auto pre-trip retains the actual check and original signature',()=>{
  const s=shorthand();
  const inspection={source:'auto_on_duty_pretrip_event',complete:true,type:'pretrip',completedAt:1490000,
    sourceEventId:'b',sourceStartMin:480,sourceEndMin:510,checked:['brakes']};
  const original={signed:true,certifiedContent:{inspection}};
  s.inspectionByDay={[day]:inspection};s.signatureByDay={[day]:original};
  const result=applySharedDutyBoundary(s,command(s,510,day,520),at);
  assert.ok(result.ok,result.error);
  assert.deepEqual(result.state.inspectionByDay[day],{...inspection,sourceEndMin:520});
  assert.deepEqual(result.state.signatureByDay[day],original);
  assert.equal(result.state.certifyStatus[day],'Needs Recertification');
  assert.equal(applySharedDutyBoundary(s,command(s,480,day,485),at).ok,false);
});

test('no handles for a gap, overlapping, synthetic, ambiguous clock, peer or future interval',()=>{
  const invalids=[
    [row('a','ON',0,480),row('b','D',500,550)],
    [row('a','ON',0,510),row('b','D',480,550)],
    [row('a','ON',0,480,{displayOnly:true}),row('b','D',480,550)],
    [row('a','ON',0,480),row('b','D',480,550,{driverId:'someoneElse'})],
    [row('a','ON',0,480),row('b','D',480,550,{specialMode:'personal_conveyance'})],
    [row('a','ON',0,480),row('a','D',480,550)]];
  for(const rows of invalids) assert.deepEqual(getSharedDutyBoundaries(book({[day]:rows}),day,at),[]);
  const gps={...shorthand(),gpsTrip:{eventId:'b',status:'active',startDay:'2026-07-07'}};
  assert.equal(boundary(gps,480),undefined);
  for(const d of ['2026-03-08','2026-11-01','2027-01-01'])
    assert.deepEqual(getSharedDutyBoundaries(book({[d]:shorthand().eventsByDay[day]}),d,new Date('2026-12-05T15:00Z')),[]);
});
