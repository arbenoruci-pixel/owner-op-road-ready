import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {finishPacketRequest} from '../../app/api/operator/finish-packet/packet.js';
import {bindOperatorWorkflowQueue} from '../../app/operator/operatorWorkflowQueue.js';
import {queueStopMail,installOperatorDocumentExecutors} from '../../app/operator/operatorWorkflowDocuments.js';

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
      if(name==='rr_pickup_mail_status')return {data:status()};
      if(name==='rr_pickup_attachments')return {data:[doc]};
      if(name!=='rr_driver_workflow_apply')throw Error('Unexpected RPC');
      state.done.push(args);
      if(state.failDone)throw Error('Lost reply');
      stop.doneAt=args.p_occurred_at;
      return {data:{requestId,stop}};
    },
    functions:{async invoke(name,{body}){
      if(body.statusOnly)return {data:status()};
      state.sends.push([name,body]);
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
