import test from 'node:test';
import assert from 'node:assert/strict';
import {checkStepLoads,savedStepIssue,scopedSteps,stepAlerts} from '../../app/operator/operatorWorkflowIssues.js';

const scope={operatorId:'own-workspace',userId:'signed-in-driver'};
const issue={...scope,loadId:'load-12345678',requestId:'request-a',kind:'workflow',stopKey:'pickup-2',action:'check_in',
  occurredAt:'2026-12-03T18:05:00Z',lastError:'This load is no longer active. Check with dispatch.',state:'review'};
const closed={operator_id:scope.operatorId,id:issue.loadId,load_number:'00789',status:'closed'};

test('closed load identifies the saved stop, local time and a concrete step for dispatch',()=>{
  const info=savedStepIssue(issue,scope,[issue,{...issue,dependencies:[issue.requestId],state:'pending'}],[closed]);
  assert.equal(info.label,'Load #00789');
  assert.equal(info.task,'Pickup 2 · Check-in');
  assert.match(info.time,/Dec 3, 2026.*12:05 PM/);
  assert.equal(info.status,'Closed');assert.equal(info.canOpen,true);
  assert.match(info.reason,/no longer active/);assert.match(info.next,/history.*dispatch/);
  assert.equal(info.waiting,1);
  assert.doesNotMatch(JSON.stringify(info),/original|delivery/i);
});

test('inbox driver and other accounts cannot supply a load number, action or navigation target',async()=>{
  const otherDriver={...issue,operatorId:'inbox-driver',payload:{loadNumber:'NOT-OURS'}};
  const otherUser={...issue,userId:'other-user',payload:{loadNumber:'PRIVATE'}};
  const otherLoad={...closed,operator_id:'inbox-driver',load_number:'NOT-OURS'};
  const rows=[otherDriver,otherUser,issue];
  assert.deepEqual(scopedSteps(rows,scope),[issue]);
  assert.equal(savedStepIssue(otherUser,scope,rows,[closed]),null);
  const unknown=savedStepIssue(issue,scope,rows,[otherLoad]);
  assert.equal(unknown.canOpen,false);assert.equal(unknown.label,'Load reference …12345678');
  const client={
    from(name){assert.equal(name,'rr_lease_loads');return this;},
    select(fields){assert.match(fields,/load_number/);return this;},
    eq(column,id){assert.equal(column,'operator_id');assert.equal(id,scope.operatorId);return this;},
    in(column,ids){assert.equal(column,'id');assert.deepEqual(ids,[issue.loadId]);return {data:[otherLoad,{...closed,id:'different'},closed]};}
  };
  assert.deepEqual(await checkStepLoads(client,scope,[issue.loadId]),[closed]);
});

test('sign-in, assignment, missing evidence and mail issues get different explanations and actions',()=>{
  const get=changes=>savedStepIssue({...issue,lastError:'',...changes},scope,[],[]);
  assert.match(get({state:'blocked'}).next,/sign in.*same driver/);
  assert.match(get({lastError:'This stop changed.'}).next,/assigned driver and stop/);
  assert.match(get({lastError:'Assigned load unavailable.'}).next,/driver/);
  assert.match(get({action:'handled',stopKey:'delivery-1'}).task,/Delivery 1 · Unloading/);
  assert.match(get({action:'sent:private-id'}).task,/Manual email confirmation$/);
  const doc=get({kind:'document',stopKey:'delivery-1',payload:{category:'pod'}});
  assert.equal(doc.task,'Delivery 1 · POD upload');
  assert.match(doc.next,/Compare the files/);
  const email={...issue,kind:'send',lastError:'',payload:{recipient:'broker@example.test',loadNumber:'00789'}};
  const mail=savedStepIssue(email,scope,[email],[]);
  assert.match(mail.next,/email history/);assert.equal(mail.label,'Load #00789');
  assert.doesNotMatch(JSON.stringify(mail),/broker@example|original is safe/);
  assert.equal(get({}).reason,'The server did not confirm this step.');
});

test('real cancelled loads remain inspectable while retired practice loads are excluded',()=>{
  const info=changes=>savedStepIssue(issue,scope,[issue],[{...closed,status:'cancelled',...changes}]);
  assert.equal(info({}).status,'Cancelled');assert.equal(info({}).canOpen,true);
  assert.equal(info({load_number:'TEST-100'}).canOpen,false);
});

test('opaque stop IDs resolve within their own route and cached projections never count as server proof',async()=>{
  const row={...issue,stopKey:'b'.repeat(32)+'-1'};
  const stop={key:row.stopKey,kind:'delivery',number:3};
  const cache=new Map([[issue.loadId,[{...stop,terminalProgress:{checkedInAt:issue.occurredAt}}]]]);
  const saved=savedStepIssue(row,scope,[row],[closed],cache);
  assert.equal(saved.task,'Delivery 3 · Check-in');
  assert.equal(saved.progress,'');
  const calls=[];
  const client={
    from(){return this;},select(){return this;},eq(){return this;},
    in(){return {data:[closed,{...closed,id:'another-driver',operator_id:'other'}]};},
    rpc(name,args){calls.push([name,args]);return {data:[stop]};}
  };
  const live=await checkStepLoads(client,scope,[issue.loadId]);
  assert.deepEqual(calls,[['rr_lease_driver_route',{p_load_id:issue.loadId}]]);
  assert.match(savedStepIssue(row,scope,[row],live,cache).progress,/no server time/);
  stop.terminalProgress={checkedInAt:'2026-12-03T18:04:00Z'};
  assert.match(savedStepIssue(row,scope,[row],live,cache).progress,/12:04 PM/);
});

test('retired practice loads disappear before Details without inspecting the stops or hiding the real load',async()=>{
  const loads=['TEST-70299718-1212','TEST-70299718-1212-R2','TEST-70299718-1212-R3','RR-POD-LIVE-QA-1126','70299718']
    .map((load_number,i)=>({...closed,id:'trip-'+i,status:'cancelled',load_number}));
  const rows=loads.map(({id},i)=>({...issue,loadId:id,requestId:'check-'+i,action:'complete'}));
  const ids=loads.map(l=>l.id);
  const routes=[];
  const client={
    from(){return this;},select(){return this;},eq(){return this;},
    in(){return {data:loads};},rpc(name,p){routes.push(p.p_load_id);return {data:[]};}
  };
  const live=await checkStepLoads(client,scope,ids,{routes:false});
  assert.deepEqual(routes,[]);
  const {pending,issues,dismissed}=stepAlerts(rows,scope,live);
  assert.deepEqual(pending,[rows[4]]);
  assert.deepEqual(issues,pending);
  assert.deepEqual(dismissed,[]);
  await checkStepLoads(client,scope,ids);
  assert.deepEqual(routes,[ids[4]]);
  const hidden=stepAlerts(rows.map(row=>({...row,alertDismissed:true})),scope,live);
  assert.equal(hidden.issues.length,0);
  assert.deepEqual(hidden.dismissed.map(row=>row.loadId),[ids[4]]);
  assert.equal(hidden.pending[0].state,'review');
});

test('a stale name, an active training session or a different operator cannot retire this step',()=>{
  const local={...issue,payload:{loadNumber:'TEST-70299718-1212'}};
  for(const loads of [[],[{...closed,load_number:'TEST-1',operator_id:'unrelated'}],
    [{...closed,load_number:'TEST-1',status:'assigned'}],[{...closed,load_number:'70299718'}]]){
    assert.deepEqual(stepAlerts([local],scope,loads).issues,[local]);
  }
});
