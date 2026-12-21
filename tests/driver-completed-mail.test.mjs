import test from 'node:test';
import assert from 'node:assert/strict';
import {checkStepLoads,completedMailHistory,stepAlerts} from '../app/operator/operatorWorkflowIssues.js';
import {finishHold} from '../app/operator/stopFinish.js';

const scope={userId:'driver',operatorId:'operator'};
function fixture(){
  const key={...scope,loadId:'old',stopKey:'drop',epoch:'phone'};
  const upload={...key,kind:'document',state:'confirmed',requestId:'doc'};
  const mail={...key,kind:'send',state:'review',requestId:'email',dependencies:['doc'],payload:{purpose:'delivery'}};
  const finish={...key,kind:'workflow',action:'complete',state:'pending',requestId:'finish',
    dependencies:['email'],payload:{routeVersion:'route',driverVersion:'driver'}};
  const pod={id:'final',original:true,rejected:false};
  const stop={key:'drop',kind:'delivery',doneAt:'2026-12-21T14:15:47Z',pods:[pod],
    workflowRouteVersion:'route',workflowDriverVersion:'driver'};
  const load={id:'old',operator_id:'operator',status:'delivered',final_pod_id:'final',serverStops:[stop]};
  return {upload,mail,finish,pod,stop,load,entries:[upload,mail,finish]};
}

test('only the old delivery pair moves to Docs, with the held mail and queue intact',()=>{
  const {entries,load,finish,mail}=fixture();
  const other={...mail,requestId:'active-doc',kind:'document',loadId:'next',dependencies:[]};
  entries.push(other);
  const original=structuredClone(entries);
  const history=completedMailHistory(entries,scope,[load]);
  assert.deepEqual(history,new Set(['email','finish']));
  const live=stepAlerts(entries.filter(row=>!history.has(row.requestId)),scope,[load]);
  assert.deepEqual(live.issues,[other]);
  assert.deepEqual(live.pending,[other]);
  assert.deepEqual(entries,original);
  assert.equal(finishHold(entries,finish),mail);
});

test('no delivery or mail is inferred from a local projection, mismatched stop, or missing original',()=>{
  for(const change of [
    f=>delete f.load.serverStops, f=>f.load.status='assigned', f=>f.load.operator_id='other',
    f=>f.load.final_pod_id='different',f=>f.stop.key='different',f=>f.stop.doneAt=null,
    f=>f.stop.arrivalNeedsReview=true,f=>f.stop.pendingSync=true,f=>f.stop.localOnly=true,
    f=>f.stop.workflowDriverVersion='changed',f=>f.stop.workflowRouteVersion='changed',
    f=>f.pod.rejected=true,f=>f.pod.original=false,f=>f.pod.is_current=false,
    f=>f.mail.payload.purpose='pickup',f=>f.mail.state='blocked',f=>f.mail.recoveryConflict=true,
    f=>f.upload.state='review',f=>f.finish.epoch='other',f=>f.finish.state='conflict',
    f=>f.entries.push({...f.finish,requestId:'later',dependencies:['finish']}),
  ]){
    const f=fixture();
    change(f);
    assert.equal(completedMailHistory(f.entries,scope,[f.load]).size,0,String(change));
  }
});

test('lookup uses the scoped network route only for a matching completed delivery',async()=>{
  const {load,stop}=fixture();
  const calls=[];
  const client={
    from:()=>({select:()=>({eq:(field,value)=>({in:()=>{
      assert.equal(field,'operator_id');
      assert.equal(value,scope.operatorId);
      return {data:[{...load,serverStops:undefined},{...load,id:'next',status:'assigned'},
        {...load,id:'unrelated',operator_id:'another'}]};
    }})})}),
    rpc:async(name,args)=>{calls.push([name,args]);return {data:[stop]};}
  };
  const result=await checkStepLoads(client,scope,['old','next','unrelated'],{routes:item=>item.status==='delivered'});
  assert.deepEqual(calls,[['rr_lease_driver_route',{p_load_id:'old'}]]);
  assert.equal(result.length,2);
  assert.deepEqual(result[0].serverStops,[stop]);
});
