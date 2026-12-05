import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareExactManual,exactManualApplied} from '../../lib/owner-op-cloud/exactManualDuty.js';
import {officerSignedFingerprint} from '../../source/src/modules/smart-import/officerSimulation.js';

const previous='2026-02-10',day='2026-02-11',id='00000000-0000-4000-8111-000000000001';
const now=new Date('2026-02-12T12:00:00Z');
const make=(id,status,startMin,endMin,detail={})=>({id,status,startMin,endMin,source:'manual',city:'Sample City',state:'IL',...detail});
const ref=(day,{id,status,startMin,endMin})=>({day,id,status,startMin,endMin});
function fixture() {
  const before=make('left','OFF',90,1440,{paperLogEndV110315:true}),target=make('blank','OFF',0,100,{state:''}),after=make('right','ON',100,110);
  const signed=events=>{
    const certifiedContent={day,events:events.map(row=>({...row})),version:1,homeTimezone:'America/Chicago'};
    return {signed:true,certifiedContent,certifiedFingerprint:officerSignedFingerprint(certifiedContent)};
  };
  const book={homeTerminalTimeZone:'America/Chicago',currentStatus:'OFF',activeDriverId:'driver_primary',eventsByDay:{[previous]:[before],[day]:[target,after]},
    signatureByDay:{[day]:signed([target,after])},logbookEditHistoryByDay:{},certifyStatus:{[day]:'Certified'}};
  const manifest={version:2,driverId:'driver_primary',kind:'missing_state',day,startMin:0,endMin:100,status:'OFF',before:ref(previous,before),after:ref(day,after),
    targetId:'blank',city:'Sample City',state:'IL',signatures:{[day]:book.signatureByDay[day].certifiedFingerprint,[previous]:null},reason:'Owner confirmed the missing state.'};
  return {book,manifest};
}
function gapFixture() {
  const {book,manifest}=fixture();
  book.eventsByDay[day].shift();
  delete book.signatureByDay[day]; delete book.certifyStatus[day];
  return {book,manifest:{...manifest,kind:'confirmed_gap',targetId:null,city:'',state:'',signatures:{[day]:null,[previous]:null},reason:'I confirm the exact off-duty interval.'}};
}
test('blank-state correction changes only the witnessed state, keeps signature bytes, and records reviewable history',()=>{
  const {book,manifest}=fixture(), before=structuredClone(book),result=prepareExactManual(book,manifest,id,now);
  assert.ok(result.ok,result.reason);assert.deepEqual(book,before);
  assert.deepEqual(result.state.eventsByDay[day][0],{...before.eventsByDay[day][0],state:'IL'});
  assert.deepEqual(result.state.eventsByDay[previous],before.eventsByDay[previous]);
  assert.deepEqual(result.state.eventsByDay[day][1],before.eventsByDay[day][1]);
  assert.deepEqual(result.state.signatureByDay,before.signatureByDay);assert.equal(result.state.certifyStatus[day],'Needs Recertification');
  assert.deepEqual(result.state.logbookEditHistoryByDay[day][0].beforeEvents,before.eventsByDay[day]);
  assert.deepEqual(result.state.logbookEditHistoryByDay[day][0].afterEvents,result.state.eventsByDay[day]);
  assert.deepEqual(result.candidateIds,[id]);assert.deepEqual(result.days,[day]);assert.ok(exactManualApplied(result.state,manifest,id));
  assert.equal(prepareExactManual(result.state,manifest,id,now).ok,false);
  result.state.eventsByDay[day][0].state='WI';assert.equal(exactManualApplied(result.state,manifest,id),false);
});
test('reject different driver, competing geography, stale boundaries and signatures',()=>{
  for(const change of [
    b=>{b.eventsByDay[previous][0].state='WI';}, b=>{b.eventsByDay[day][1].city='Somewhere else';},
    b=>{b.eventsByDay[day][0].state='IA';}, b=>{b.eventsByDay[day][1].id='replacement';}, b=>{b.eventsByDay[day][0].endMin=99;},
    b=>{b.eventsByDay[day].push(make('ambiguous','OFF',14,16));}, b=>{b.activeDriverId='second';},
    (b,m)=>{const signed=b.signatureByDay[day];signed.certifiedContent.events[0].state='WI';
      signed.certifiedFingerprint=m.signatures[day]=officerSignedFingerprint(signed.certifiedContent);},
    b=>{b.signatureByDay[day].certifiedContent.events.pop();}, b=>{b.teamLogbooksByDriverId={second:{eventsByDay:{[day]:[b.eventsByDay[day][0]]}}};},
    b=>{b.eventsByDay[previous][0].synthetic=true;}, b=>{b.eventsByDay[day][1].specialMode='pc';}
  ]) {
    const {book,manifest}=fixture();change(book,manifest);const before=structuredClone(book);
    assert.equal(prepareExactManual(book,manifest,id,now).ok,false,change.toString());assert.deepEqual(book,before);
  }
});
test('separately authorized exact continuation retains explicit stop and makes a finite, manual, auditable entry',()=>{
  const {book,manifest}=gapFixture(),before=structuredClone(book),result=prepareExactManual(book,manifest,id,now);
  assert.ok(result.ok,result.reason);assert.deepEqual(book,before);assert.deepEqual(result.state.eventsByDay[previous],before.eventsByDay[previous]);
  const added=result.state.eventsByDay[day][0];assert.deepEqual([added.status,added.startMin,added.endMin],['OFF',0,100]);
  assert.equal(added.paperLogEndV110315,true);assert.equal(added.city,'');assert.equal(result.state.certifyStatus[day],'Needs signature');
  assert.deepEqual([added.previousEventId,added.previousEventDay,added.nextEventId,added.nextEventDay],['left',previous,'right',day]);
  assert.ok(exactManualApplied(result.state,manifest,id));assert.equal(result.state.logbookEditHistoryByDay[day][0].kind,'insert');
  const tampered=structuredClone(result.state);tampered.eventsByDay[day][0].previousEventId='someone-else';
  assert.equal(exactManualApplied(tampered,manifest,id),false);
  tampered.eventsByDay[day][0].previousEventId='left';tampered.eventsByDay[previous][0].status='SB';
  assert.equal(exactManualApplied(tampered,manifest,id),false);
  result.state.eventsByDay[day][0].endMin=101;assert.equal(exactManualApplied(result.state,manifest,id),false);
});
test('current tail ends only at an already elapsed, explicitly confirmed cutoff and stays closed on a later device visit',()=>{
  const {book,manifest}=gapFixture();const started=new Date(day+'T10:00:00Z');book.eventsByDay[day]=[];
  manifest.after=null;
  const result=prepareExactManual(book,manifest,id,started,started);
  assert.ok(result.ok,result.reason);
  const later=prepareExactManual(book,manifest,id,now,started);assert.ok(later.ok,later.reason);
  assert.equal(result.state.eventsByDay[day][0].endMin,100);
  assert.equal(result.state.eventsByDay[day][0].nextEventId,null);assert.equal(result.state.eventsByDay[day][0].nextEventDay,null);
  assert.ok(exactManualApplied(result.state,manifest,id));
  assert.equal(prepareExactManual(book,{...manifest,endMin:241},id,now,started).ok,false);
  assert.equal(prepareExactManual(book,manifest,id,started,new Date(previous+'T12:00:00Z')).ok,false);
  assert.equal(prepareExactManual(book,manifest,id,new Date(day+'T06:20:00Z'),started).ok,false);
});
test('gaps with changed or overlapping evidence, future dates, wrong status or signed occupied time fail atomically',()=>{
  for(const change of [
    b=>{b.eventsByDay[day].push(make('other','D',5,20));}, b=>{b.eventsByDay[day][0].startMin++;},
    (b,m)=>{m.status='ON';},(b,m)=>{m.endMin=40;},(b,m)=>{m.status=m.before.status='D';b.eventsByDay[previous][0].status='D';},
    b=>{b.eventsByDay[day][0].driverId='second';}, (b,m)=>{m.after=null;},
    (b,m)=>{const c={day,version:1,events:[make('historic','ON',33,50)]};const f=officerSignedFingerprint(c);m.signatures[day]=f;b.signatureByDay[day]={signed:true,certifiedContent:c,certifiedFingerprint:f};}
  ]) {
    const {book,manifest}=gapFixture();change(book,manifest);const before=structuredClone(book);
    assert.equal(prepareExactManual(book,manifest,id,now).ok,false,change.toString());assert.deepEqual(book,before);
  }
});

test('recovery retains account/record locks, one bounded batch and exact acknowledgement after durable verification',()=>{
  const runtime=readFileSync('lib/owner-op-cloud/confirmedDutyDelivery.js','utf8'),ui=readFileSync('source/src/modules/cloud/AuthorizedLogbookRecoveryPage.jsx','utf8');
  assert.ok(runtime.includes("await rpc('rr_pending_duty_repair_v1',params)"));assert.ok(runtime.includes("await rpc('rr_pending_exact_manual_duty_v1',params)"));
  assert.ok(runtime.includes("job.exact?'rr_ack_exact_manual_duty_v1':'rr_ack_duty_repair_v1'"));
  assert.ok(runtime.includes('latest.exact!==job.exact'));assert.ok(runtime.includes('canonical(fresh)!==canonical(stored)'));
  assert.ok(runtime.includes('await queueDayChanges'));assert.ok(runtime.includes("location.hash!=='#confirmed-duty'"));
  assert.ok(runtime.includes('if(next?.id===job.id)'));assert.ok(runtime.includes('more:!!next'));assert.ok(ui.includes("if(result.status==='conflict') conflicts.set(result.jobId,result.error)"));assert.ok(ui.includes('if(!result.deferred && conflicts.size)'));
  assert.ok(ui.includes('if(result.more)'));assert.ok(ui.includes('if(batchCount>=8)'));assert.ok(ui.includes('timer=setTimeout(run,250)'));
});

for(const [kind,build] of [['missing state',fixture],['confirmed gap',gapFixture]]) {
test('fake original device commits '+kind+' once after a previous conflict and recovers an interrupted acknowledgement',async()=>{
  const {book,manifest}=build();
  const active={active:true,uid:'owner',sid:'session',generation:5}, first={id:'legacy-conflict',manifest:{version:1}}, exact={id,manifest,createdAt:now.toISOString()};
  const events=[],journal=new Map(),snapshots=new Map([['app',{key:'app',state:structuredClone(book)}]]);let firstPending=true, exactPending=true, interrupted=true;
  const table=records=>({
    async get(k){return structuredClone(records.get(k));},
    async add(row){assert.ok(!records.has(row.key));records.set(row.key,structuredClone(row));},
    async put(row){records.set(row.key,structuredClone(row));}
  });
  const db={app_snapshots:table(snapshots),sync_meta:table(journal),transaction:async(...parts)=>parts.at(-1)()};
  const win=new EventTarget();let live=structuredClone(book);win.__rrAccountState=()=>live;
  win.addEventListener('road-ready-account-apply',e=>{live=e.detail;});
  const api={
    cloudClient:()=>({rpc:async(name,args)=>{
      assert.equal(args.p_generation,5);assert.equal(args.p_device,'original');
      if(name==='rr_pending_duty_repair_v1')return {data:firstPending?first:null};
      if(name==='rr_pending_exact_manual_duty_v1')return {data:exactPending?exact:null};
      if(name==='rr_ack_duty_repair_v1'){assert.equal(args.p_status,'conflict');firstPending=false;events.push('legacy conflict');}
      else if(name==='rr_ack_exact_manual_duty_v1'){
        assert.ok(exactManualApplied(snapshots.get('app').state,manifest,id));assert.deepEqual(args.p_receipt.candidateIds,[id]);
        if(interrupted){interrupted=false;return {error:Error('offline during acknowledgement')};}
        exactPending=false;events.push('exact receipt');
      } else assert.fail(name);
      return {data:{id:args.p_job,status:args.p_status}};
    }}),
    assertActiveDevice:async()=>active,deviceId:()=>'original',deviceSessionStatus:()=>active,HANDOFF_KEY:'handoff',
    accountStatus:()=>({phase:'idle'}),getOwnerOpDb:()=>db,APP_STATE_KEY:'app',flushAppSnapshots:async()=>{},
    canonical:v=>JSON.stringify(v),bounded:promise=>promise,queueDayChanges:async()=>events.push('queued day'),
    exactManualApplied,prepareExactManual,prepareConfirmedDelivery:()=>({ok:false,reason:'Original historical boundaries changed.'}),
    window:win,navigator:{onLine:true,locks:{request:async(_key,...args)=>args.at(-1)({})}},
    document:{visibilityState:'visible',querySelector:()=>null,activeElement:null},localStorage:{getItem:()=>active.uid},
    location:{pathname:'/logbook-recovery',hash:'#confirmed-duty'},
  };
  const source=readFileSync('lib/owner-op-cloud/confirmedDutyDelivery.js','utf8').replace(/^import [^\n]+;$/gm,'').replace(/^export /gm,'');
  const run=Function(...Object.keys(api),source+'\nreturn checkConfirmedDutyDelivery;')(...Object.values(api));
  const conflict=await run({applyHere:true});assert.equal(conflict.status,'conflict');assert.equal(conflict.more,true);
  await assert.rejects(run({applyHere:true}),/offline during acknowledgement/);
  assert.ok(exactManualApplied(snapshots.get('app').state,manifest,id));assert.ok(snapshots.has([...snapshots.keys()].find(k=>k.endsWith(':before'))));
  if(kind==='confirmed gap'){
    const row=snapshots.get('app').state.eventsByDay[day][0];assert.equal(row.source,'coverage_fix_wizard');assert.equal(row.manualCorrectionRequest,id);
    assert.deepEqual([row.previousEventId,row.previousEventDay,row.nextEventId,row.nextEventDay],['left',previous,'right',day]);
  }
  const done=await run({applyHere:true});assert.equal(done.status,'applied');assert.equal(done.more,false);
  assert.deepEqual(events,['legacy conflict','queued day','exact receipt']);assert.equal(live.logbookEditHistoryByDay[day].length,1);
  assert.deepEqual(live.signatureByDay,book.signatureByDay);assert.deepEqual(await run({applyHere:true}),{});
});
}
