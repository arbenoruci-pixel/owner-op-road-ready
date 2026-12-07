import assert from 'node:assert/strict';
import test from 'node:test';
import {deliveryRecipient,emailUploadedPod,pendingDeliveryFiles,podEmailMessage} from '../../app/operator/deliveryPodMail.js';

const recipient='assigned@example.test';
const load={id:'fixture',load_type:'FREIGHT',status:'assigned',broker_rules:{brokerEmail:recipient}};
const stop={kind:'delivery',number:4,key:'current',arrivedAt:'2026-12-07T10:00:00Z',pods:[],
  terminalProgress:{handledAt:'2026-12-07T10:45:00Z'},arrivalNotifyEmail:'receiver@example.test'};
const result={loadId:load.id,documentId:'signed',stopKey:stop.key,orphan:false,review_status:'PENDING'};
const original={id:'signed',name:'Fixture.pdf',original:true,rejected:false};
const accepted={documentId:original.id,stopKey:stop.key,kind:'pod',status:'accepted'};

function fixture({receipts=[],preflight='ready',send='accepted',to=recipient}={}){
  const calls=[];
  const client={
    async rpc(name,args){
      assert.equal(name,'rr_driver_stop_mail_receipts');
      assert.equal(args.p_load_id,load.id);
      if(receipts==='offline')throw TypeError('Network');
      return {data:receipts};
    },
    functions:{async invoke(name,{body}){
      calls.push({name,body});
      if(!body.statusOnly && send==='offline')throw TypeError('Network');
      return {data:{recipient:to,status:body.statusOnly?preflight:send}};
    }},
  };
  return {client,calls,run:(receipt=result,where=stop)=>emailUploadedPod(client,load,where,receipt,recipient)};
}

test('final signed upload sends only this original to the assigned broker after checking status',async()=>{
  const {run,calls}=fixture();
  assert.equal(await run(), 'accepted');
  assert.deepEqual(calls,[true,false].map(statusOnly=>({name:'rr-arrival-pod-mail',
    body:{loadId:load.id,stopKey:stop.key,recipient,documentIds:['signed'],statusOnly,purpose:'delivery_review'}})));
  assert.match(podEmailMessage('accepted'),/submitted/);
});

test('never borrow a facility, former stop, stale broker or unassigned document',async()=>{
  for(const patch of [{status:'closed'},{load_type:'TONU'},{broker_rules:{}},{broker_rules:{brokerEmail:'bad'}},
    {broker_rules:{},steps:[{title:'Broker contact',brokerEmail:recipient},{title:'Broker contact',brokerEmail:'other@example.test'}]}])
    assert.equal(deliveryRecipient({...load,...patch},stop),'');
  for(const patch of [{arrivedAt:null},{doneAt:'done'},{arrivalNeedsReview:true},{kind:'pickup'}])
    assert.equal(deliveryRecipient(load,{...stop,...patch}),'');
  const {calls,run}=fixture();
  for(const patch of [{loadId:'other'},{stopKey:'prior'},{documentId:null},{orphan:true},
    ...['APPROVED','ALREADY_FILED','CORRECTION_REVIEW','REJECTED',null].map(review_status=>({review_status}))])
    assert.equal(await run({...result,...patch}),'manual');
  assert.equal(await run(result,{...stop,pods:[original]}),'manual');
  assert.deepEqual(calls,[]);
});

test('previous handoffs, unclear status or changed recipient never generate another send',async()=>{
  for(const opts of [{receipts:[accepted]},{receipts:'offline'},{to:'new@example.test'},
    ...['sending','review','preparing','unknown','accepted','retry','stale','unavailable','attachment_limit'].map(preflight=>({preflight}))]){
    const {calls,run}=fixture(opts);await run();
    assert.equal(calls.some(c=>!c.body.statusOnly),false);
  }
  const manual=fixture();
  assert.equal(await manual.run(result,{...stop,terminalProgress:{manuallySentDocumentId:'signed'}}),'already');
  assert.deepEqual(manual.calls,[]);
  const lost=fixture({send:'offline'});
  assert.equal(await lost.run(),'unknown');assert.equal(lost.calls.length,2);
  assert.match(podEmailMessage('unknown'),/check/i);
  assert.match(podEmailMessage('retry'),/not sent/);
});

test('completion reviews unsent originals only, even on the final drop, without sending',async()=>{
  const prior={...stop,key:'prior',pods:[{...original,id:'prior'}]};
  const last={...stop,doneAt:'done',pods:[original,{...original,id:'sent'},{...original,id:'rejected',rejected:true},
    {...original,id:'private',original:false},{...original,id:'manual'}],terminalProgress:{manuallySentDocumentId:'manual'}};
  const {client,calls}=fixture({receipts:[{...accepted,documentId:'sent'}]});
  const pending=await pendingDeliveryFiles(client,load,[prior,last],last);
  assert.deepEqual(pending.map(f=>f.id),['signed']);
  assert.deepEqual(calls,[]);
});
