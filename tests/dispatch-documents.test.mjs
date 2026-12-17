import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchChecks, lateStops, completedPaperwork, submissionVerified} from '../app/operator/stopSync.js';

const iso=n=>new Date(n).toISOString();
const stop={key:'b',number:2,kind:'delivery',place:'Sample warehouse',terminalProgress:{handledAt:iso(0)},pods:[{id:'new'}],doneAt:iso(10000)};
const sent={status:'accepted',documentId:'new',kind:'pod',stopKey:'b',at:iso(20000)};
const manual=(id)=>({...stop,terminalProgress:{...stop.terminalProgress,manuallySentAt:iso(5000),manuallySentDocumentId:id}});

function fakeOffice(route,receipts){
  const calls=[];
  const q={};
  for(const method of ['select','in','eq','is','order','limit'])q[method]=()=>q;
  q.abortSignal=async()=>({data:[{id:'load',operator_id:'driver',load_number:'42'},{id:'test',load_number:'TEST_1'}]});
  return {calls,from(name){assert.equal(name,'rr_lease_loads');return q;},
    rpc(name,args){
      assert.deepEqual(args,{p_load_id:'load'});
      assert.ok(['rr_lease_driver_route','rr_driver_stop_mail_receipts'].includes(name));
      calls.push(name);
      return {abortSignal:async()=>({data:name==='rr_lease_driver_route'?route:receipts})};
    }};
}

test('arrival and recent unload do not trigger office issues, delayed paperwork stays neutral',async()=>{
  const waiting={...stop,pods:[],doneAt:null};
  assert.deepEqual(lateStops([waiting],[],299999),[]);
  const [reminder]=await dispatchChecks(fakeOffice([waiting,{...stop,key:'other',terminalProgress:{checkedInAt:iso(0)}}],[]),['driver']);
  assert.equal(reminder.level,'waiting');
  assert.equal(reminder.label,'Delivery 2 · Sample warehouse');
  assert.doesNotMatch(reminder.message,/mail|resend|fail/i);
});

test('clears a manual confirmation only for the current file and current recipient',async()=>{
  const office=fakeOffice([manual('new')],[]);
  assert.deepEqual(await dispatchChecks(office,['driver']),[]);
  assert.deepEqual(office.calls,['rr_lease_driver_route']);
  for(const id of ['old',null])assert.equal(lateStops([manual(id)],[]).length,1);
});

test('each current POD needs evidence from the correct stop and document type',()=>{
  for(const mismatched of [{kind:'bol'},{documentId:'old'},{stopKey:'other'},{documentId:undefined}]){
    assert.equal(lateStops([stop],[{...sent,...mismatched}]).length,1);
  }
  const files={...stop,pods:[{id:'old',is_current:false},{id:'invalid',rejected:true},{id:'new'},{id:'second'}]};
  assert.equal(lateStops([files],[sent]).length,1);
  assert.equal(lateStops([files],[sent,{...sent,documentId:'second'}]).length,0);
});

test('pending email timer counts only from a known attempt',async()=>{
  const sending={...sent,status:'sending',at:iso(800000)};
  assert.deepEqual(lateStops([stop],[sending],1099999),[]);
  assert.equal(lateStops([stop],[sending],1100000).length,1);
  const [unverified]=await dispatchChecks(fakeOffice([stop],[]),['driver']);
  assert.equal(unverified.level,'review');
  assert.doesNotMatch(unverified.message,/minutes|fail/i);
  const [alert]=await dispatchChecks(fakeOffice([stop],[sending]),['driver']);
  assert.match(alert.message,/after 5 minutes/);
});

test('active paperwork and rejected documents remain distinct',async()=>{
  const [active,rejected,failed]=await dispatchChecks(fakeOffice([
    {...stop,key:'a',doneAt:null},
    {...stop,key:'c',pods:[{id:'old',rejected:true}]},
    stop
  ],[{...sent,status:'returned'}]),['driver']);
  assert.equal(active.level,'waiting');
  assert.match(active.message,/Finish/);
  assert.equal(rejected.level,'action');
  assert.match(rejected.message,/correction/);
  assert.equal(failed.level,'action');
});

test('pickup BOL and POD status checks are separate and read only',async()=>{
  const pickup={...stop,kind:'pickup',number:1,bolFiles:[{id:'new'}]};
  assert.equal(lateStops([pickup],[sent]).length,1);
  assert.deepEqual(await dispatchChecks(fakeOffice([pickup],[{...sent,kind:'bol'}]),['driver']),[]);
  assert.deepEqual(await dispatchChecks({},[]),[]);
});

test('the completion summary counts stops, not pages or local draft files',()=>{
  const first={key:'a',pods:[{id:'p1'},{id:'p2'}]};
  const middle={key:'b',pods:[{id:'waiting',pending:true},{id:'rejected',rejected:true},{id:'old',is_current:false}]};
  const report=completedPaperwork([first,middle,manual('new')]);
  assert.equal(report.podSummary,'2 of 3 PODs');
  assert.equal(report.reportedByOffice,true);
  assert.equal(report.lastPodIds,'[]');
  assert.equal(completedPaperwork([stop]).lastPodIds,'["new"]');
});

test('submission requires evidence for every final delivery POD, scoped to the right stop',()=>{
  assert.equal(submissionVerified([sent],'b',['new']),true);
  assert.equal(submissionVerified([sent],'b',['new','second']),false);
  assert.equal(submissionVerified([sent],'other',['new']),false);
  assert.equal(submissionVerified([{...sent,kind:'bol'}],'b',['new']),false);
  assert.equal(submissionVerified([{...sent,status:'queued'}],'b',['new']),false);
  assert.equal(submissionVerified([],'b',[]),false);
});
