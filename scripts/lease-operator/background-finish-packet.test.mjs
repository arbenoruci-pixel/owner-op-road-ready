import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {finishPacketRequest} from '../../app/api/operator/finish-packet/packet.js';
import {bindOperatorWorkflowQueue} from '../../app/operator/operatorWorkflowQueue.js';
import {stopDocumentStore} from '../../app/operator/pendingStopDocuments.js';
import {queueStopMail,queuedStopMail,installOperatorDocumentExecutors,projectOperatorWorkflowDocuments,activeDeliveryFiles,localStopDocuments} from '../../app/operator/operatorWorkflowDocuments.js';

function fixture(purpose='delivery'){
  const pickup=purpose==='pickup',id=randomUUID(),loadId=randomUUID(),operatorId=randomUUID(),userId=randomUUID(),requestId=randomUUID();
  const occurredAt='2026-01-10T17:00:00.000Z',sha256='a'.repeat(64),stopKey=purpose+'-2';
  const load={id:loadId,operator_id:operatorId,load_number:'TEST',status:'picked_up'};
  const p={loadId,userId,operatorId,requestId,occurredAt,purpose,loadNumber:load.load_number,
    routeVersion:'initial',driverVersion:'r2',stopKey,recipient:'broker@example.test',cc:pickup?'driver@example.test':'',files:[{id,sha256}]};
  const stop={key:stopKey,kind:purpose,workflowRouteVersion:p.routeVersion,workflowDriverVersion:p.driverVersion,terminalRules:{},
    terminalProgress:{handledAt:'2026-01-10T16:55:00Z'},pods:[{id,original:true,rejected:false}]};
  const doc={id,load_id:loadId,sha256,byte_size:1000,kind:pickup?'bol':'pod',attachment_kind:pickup?'bol':'pod',is_ready:true,is_current:true,operator_visible:true};
  const state={mail:'ready',sends:[],done:[],reports:[{load_id:loadId,stop_key:stopKey,payer:'broker',document_id:null,amount_cents:0}]};
  function status(){
    return {recipient:p.recipient,cc:p.cc,status:state.mail,loadNumber:p.loadNumber,awaitBrokerOk:false,source:'app',
      documentIds:state.wrong?['other']:[id],parts:1,sentParts:state.mail==='accepted'?1:0,count:1};
  }
  const client={
    auth:{getUser:async()=>({data:{user:{id:userId,email_confirmed_at:'verified'}}})},
    from(name){
      return {select(){return this;},eq(){return this;},in(){return this;},
        then(accept){return accept({data:name==='rr_lease_loads'?[load]:[doc]});}};
    },
    async rpc(name,args){
      if(name==='rr_lease_driver_route')return {data:[stop]};
      if(name==='rr_driver_delivery_lumpers')return {data:state.reports};
      if(name==='rr_driver_delivery_mail_held'){
        state.proof=args;
        return state.proofError?{error:{code:'offline'}}:{data:state.held===true};
      }
      if(name==='rr_pickup_mail_status')return {data:status()};
      if(name==='rr_pickup_attachments')return {data:[doc]};
      if(name!=='rr_driver_workflow_apply')throw Error('Unexpected RPC');
      state.done.push(args);
      if(state.failDone)throw Error('Lost reply');
      stop.doneAt=args.p_occurred_at;
      return {data:{requestId:state.wrongId?'other':requestId,action:'complete',status:'applied',stop}};
    },
    functions:{async invoke(name,{body}){
      if(body.statusOnly)return {data:status()};
      state.sends.push([name,body]);
      if(state.routeReview){
        state.mail='retry';
        return {data:{...status(),status:'review'}};
      }
      state.mail=state.uncertain?'sending':'accepted';
      return {data:status()};
    }}
  };
  const config={url:'https://example.test',key:'test',clientFactory:()=>client};
  const call=async(input=p,authorization='Bearer simulated')=>{
    const request=new Request('https://example.test/api/operator/finish-packet',{method:'POST',headers:{authorization,'Content-Type':'application/json'},body:JSON.stringify(input)});
    const response=await finishPacketRequest(request,config);
    return response.json();
  };
  return {p,stop,doc,load,client,state,call};
}

for(const purpose of ['pickup','delivery']){
  test(purpose+' API submits once and applies only the matching persisted Finish ID after acceptance',async()=>{
    const {call,state,p,doc}=fixture(purpose);
    const result=await call();
    assert.equal(result.status,'accepted');
    assert.deepEqual(state.sends.map(([name,body])=>[name,body.documentIds]),[[purpose==='pickup'?'rr-pickup-packet':'rr-arrival-pod-mail',[doc.id]]]);
    assert.deepEqual(state.done,[{p_request_id:p.requestId,p_stop_key:p.stopKey,p_load_id:p.loadId,p_operator_id:p.operatorId,p_action:'complete',
      p_occurred_at:p.occurredAt,p_payload:{routeVersion:p.routeVersion,driverVersion:p.driverVersion}}]);
    assert.equal((await call()).status,'accepted');
    assert.equal(state.sends.length,1);assert.equal(state.done.length,1);
  });
  test(purpose+' packet never completes from an uncertain submission or an unrelated receipt',async()=>{
    const {call,state}=fixture(purpose);
    state.uncertain=true;
    assert.notEqual((await call()).status,'accepted');assert.equal(state.done.length,0);
    await call();assert.equal(state.sends.length,1);assert.equal(state.done.length,0);
    if(purpose==='pickup'){
      state.wrong=true;state.mail='accepted';assert.equal((await call()).status,'review');assert.equal(state.done.length,0);
    }
  });
  test(purpose+' hands off the immutable selection and reconciles local IDs without transferring file bytes',async()=>{
    const {p,call,state,load,stop,client,doc}=fixture(purpose);
    const handlers={},entries=[];
    const queue={scope:{userId:p.userId,operatorId:p.operatorId},snapshot:()=>({entries}),forStop:()=>entries,
      register(kind,fn){handlers[kind]=fn;},
      async enqueueMailAndFinish(mail,{basis}){
        assert.equal(basis,stop);
        const common={...this.scope,loadId:p.loadId,stopKey:p.stopKey,state:'pending',epoch:'a'};
        const send={...mail,...common,requestId:randomUUID()};
        const finish={...common,kind:'workflow',action:'complete',requestId:p.requestId,dependencies:[send.requestId],
          occurredAt:p.occurredAt,payload:{routeVersion:p.routeVersion,driverVersion:p.driverVersion}};
        entries.push(send,finish);return {mail:send,finish};
      }};
    bindOperatorWorkflowQueue(client,queue);
    let posted;
    installOperatorDocumentExecutors(queue,{client,requestApi:async(_,path,body)=>{posted={path,body};return call(body);}});
    const args={load,stop,purpose,files:[doc],recipient:p.recipient,cc:p.cc,review:{recipient:p.recipient,cc:p.cc},finishBasis:stop};
    stop.terminalRules.awaitBrokerOk=true;
    await assert.rejects(queueStopMail(client,args),/approvals/);
    assert.equal(entries.length,0);
    stop.terminalRules.awaitBrokerOk=false;
    const queued=await queueStopMail(client,args);
    assert.equal(queued.finishRequestId,p.requestId);
    const receipt=await handlers.send(entries[0],{isCurrent:async()=>true});
    assert.equal(posted.path,'finish-packet');assert.deepEqual(posted.body,p);
    assert.equal(receipt.status,'accepted');assert.deepEqual(receipt.serverDocumentIds,[doc.id]);
    assert.equal(state.done.length,1);
  });
}

test('server checks account, scope, files, clearance, stop and lumper before any delivery submission',async()=>{
  for(const change of [f=>f.p.userId=randomUUID(),f=>f.p.operatorId=randomUUID(),f=>f.stop.workflowDriverVersion='new',
    f=>f.stop.workflowRouteVersion='new',f=>f.stop.arrivalNeedsReview=true,f=>f.stop.pods[0].rejected=true,
    f=>f.stop.terminalRules.awaitBrokerOk=true,f=>f.doc.sha256='b'.repeat(64),f=>f.state.reports=[],
    f=>f.stop.terminalProgress={},f=>f.load.cancelled_at='cancelled',f=>f.p.files.push({...f.p.files[0]})]){
    const f=fixture();change(f);
    assert.equal((await f.call()).status,'review',String(change));assert.equal(f.state.sends.length+f.state.done.length,0);
  }
  const f=fixture();assert.equal((await f.call(f.p,'')).error,'authentication_required');assert.equal(f.state.sends.length,0);
});
test('a failed completion retains the accepted mail receipt for same-ID recovery',async()=>{
  const {state,call,p}=fixture();
  state.failDone=true;assert.equal((await call()).status,'accepted');
  state.failDone=false;assert.equal((await call()).status,'accepted');
  assert.equal(state.sends.length,1);assert.deepEqual(state.done.map(x=>x.p_request_id),[p.requestId,p.requestId]);
});

test('an upload newer than the cached stop gets a read-only preview until the next route confirms membership',async t=>{
  const {client,load,stop,p,doc}=fixture();
  const scope={userId:p.userId,operatorId:p.operatorId};
  client.operatorLocalFirst={identity:async()=>scope};
  const original={id:randomUUID(),file:new File(['POD'],'signed.pdf',{type:'application/pdf'}),sha256:doc.sha256,
    category:'pod',queued:true,durable:true,ready:true};
  const operation={...scope,kind:'document',requestId:original.id,loadId:load.id,stopKey:stop.key,
    payload:{purpose:'delivery'},state:'confirmed',result:doc,confirmedAt:200};
  const queue={scope,snapshot:()=>({entries:[operation]}),forStop:()=>[operation]};
  bindOperatorWorkflowQueue(client,queue);
  t.mock.method(stopDocumentStore,'list',async()=>[original]);
  t.mock.method(stopDocumentStore,'touch',async()=>{});
  const project=async(pods,at)=>(await projectOperatorWorkflowDocuments(client,load.id,[{...stop,pods}],at))[0];
  const cached=await project([],100);
  assert.deepEqual(cached.awaitingPodRoute,[{id:original.id,serverId:doc.id,name:'signed.pdf'}]);
  assert.deepEqual(cached.pods,[]);
  const files=await localStopDocuments(client,load,stop,'delivery');
  assert.equal(files[0].file,original.file);
  assert.deepEqual(activeDeliveryFiles(cached.pods,files),[]);
  const refreshed=await project(stop.pods,300);
  assert.equal(refreshed.awaitingPodRoute,undefined);
  assert.equal(activeDeliveryFiles(refreshed.pods,files).length,1);
  const missing=await project([],300);
  assert.equal(missing.awaitingPodRoute,undefined);
  assert.equal(missing.pods.length,0);
  const rejected=await project([{...stop.pods[0],rejected:true}],100);
  assert.equal(rejected.awaitingPodRoute,undefined);
  assert.deepEqual(activeDeliveryFiles(rejected.pods,files),[]);
});

function heldDelivery(){
  const f=fixture();
  f.stop.terminalRules={sendDocument:false,awaitBrokerOk:false};
  Object.assign(f.state,{held:true,routeReview:true});
  return f;
}

test('a verified routing hold records Finish once and leaves the POD email unsent',async()=>{
  const {state,call,stop,p,doc}=heldDelivery();
  const receipt=await call();
  assert.deepEqual(state.proof,{p_load_id:p.loadId,p_stop_key:p.stopKey,p_recipient:p.recipient,p_document_ids:[doc.id]});
  assert.deepEqual(receipt,{status:'office_hold',sentParts:0,parts:1,requestId:p.requestId,stopKey:p.stopKey,
    doneAt:p.occurredAt,recipient:p.recipient,documentIds:[doc.id]});
  assert.equal(stop.doneAt,p.occurredAt);
  assert.equal(state.mail,'retry');
  assert.deepEqual(await call(),receipt);
  assert.equal(state.sends.length,1);
  assert.ok(state.done.every(args=>args.p_request_id===p.requestId));
});

test('unclear handoff, missing proof or mandatory email/clearance cannot release Finish',async()=>{
  for(const change of [f=>f.state.held=false,f=>f.state.proofError=true,f=>f.stop.terminalRules.sendDocument=true,
    f=>f.stop.terminalRules.awaitBrokerOk=true,f=>f.stop.terminalRules={},f=>f.state.mail='sending',
    f=>f.doc.is_current=false,f=>f.state.reports=[],f=>f.stop.pods[0].rejected=true,f=>f.stop.arrivalNeedsReview=true]){
    const f=heldDelivery();change(f);
    assert.notEqual((await f.call()).status,'office_hold',String(change));
    assert.equal(f.state.done.length,0,String(change));
  }
});

test('a lost Finish acknowledgement rechecks the exact hold without starting another message',async()=>{
  const {state,call,p}=heldDelivery();
  state.failDone=true;assert.equal((await call()).status,'retry');
  state.failDone=false;state.wrongId=true;assert.equal((await call()).status,'retry');
  state.wrongId=false;assert.equal((await call()).status,'office_hold');
  assert.equal(state.sends.length,1);
  assert.deepEqual(state.done.map(x=>x.p_request_id),Array(3).fill(p.requestId));
});

test('phone displays office review for a completed stop and rejects a mismatched held packet',async()=>{
  const {client,load,stop,p,doc,call}=heldDelivery(),handlers={},entries=[];
  const queue={scope:{userId:p.userId,operatorId:p.operatorId},snapshot:()=>({entries}),forStop:()=>entries,
    register(kind,fn){handlers[kind]=fn;},
    async enqueueMailAndFinish(input){
      const common={...this.scope,loadId:p.loadId,stopKey:p.stopKey,state:'pending',epoch:'a'};
      const mail={...input,...common,requestId:randomUUID()};
      const finish={...common,kind:'workflow',action:'complete',requestId:p.requestId,dependencies:[mail.requestId],
        occurredAt:p.occurredAt,payload:{routeVersion:p.routeVersion,driverVersion:p.driverVersion}};
      entries.push(mail,finish);return {mail,finish};
    }};
  bindOperatorWorkflowQueue(client,queue);
  let mismatch=true;
  installOperatorDocumentExecutors(queue,{client,requestApi:async(_,path,body)=>{
    const response=await call(body);
    return mismatch?{...response,documentIds:['different']}:response;
  }});
  await queueStopMail(client,{load,stop,purpose:'delivery',files:[doc],recipient:p.recipient,finishBasis:stop});
  const run=()=>handlers.send(entries[0],{isCurrent:async()=>true});
  await assert.rejects(run(),/receipt changed/);mismatch=false;
  const result=await run();
  assert.equal(result.status,'office_hold');
  Object.assign(entries[0],{state:'confirmed',result});
  const displayed=queuedStopMail(client,p.loadId,p.stopKey,'delivery');
  assert.equal(displayed.status,'review');
  assert.equal(displayed.sentParts,0);
  assert.equal(displayed.officeHeld,true);
});
