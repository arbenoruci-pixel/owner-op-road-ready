import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewMailRequest,stopMailFiles} from '../../app/operator/stopDocumentReview.js';
import {documentReviewMessage} from '../../supabase/functions/_shared/document-review-message.js';

const stop={kind:'delivery',number:2,key:'current',pods:[]};
const recipient='dispatch@example.test';
const file={id:'pod2',name:'Signed.pdf',stopKey:stop.key};
test('completion review only offers verified originals from this stop',()=>{
  const first={kind:'delivery',number:1,key:'prior',pods:[{id:'pod1',original:true,rejected:false}]};
  assert.deepEqual(stopMailFiles([first,stop],stop),[]);
  const second={...stop,pods:[{id:'pod2',name:'Signed.pdf',original:true,rejected:false},{id:'old',original:true,rejected:true}]};
  assert.deepEqual(stopMailFiles([first,second],second),[{...file,stopLabel:'Delivery 2'}]);
});
test('opening document review checks status; only explicit submission sends the reviewed attachment',async()=>{
  const calls=[];
  const client={functions:{invoke:async(name,{body})=>{calls.push({name,body});return {data:{status:body.statusOnly?'ready':'accepted',recipient}};}}};
  const args={client,loadId:'load1',stop,recipient,files:[file]};
  assert.equal(await reviewMailRequest({...args,statusOnly:true}),'ready');
  assert.equal(await reviewMailRequest({...args,statusOnly:false}),'accepted');
  assert.equal(calls[0].name,'rr-arrival-pod-mail');
  assert.deepEqual(calls[0].body,{loadId:'load1',stopKey:stop.key,recipient,documentIds:['pod2'],purpose:'delivery_review',statusOnly:true});
  assert.equal(calls[1].body.statusOnly,false);
  assert.equal(await reviewMailRequest({...args,files:[{...file,stopKey:'other'}],statusOnly:false}),'stale');
  assert.equal(calls.length,2);
});
test('pickup preflight is read only and changing the recipient invalidates the selection',async()=>{
  const calls=[];const pickup={...stop,kind:'pickup'};
  const client={rpc:async(name,args)=>{calls.push(name);return {data:{status:'ready',recipient}};},
    functions:{invoke:async(name,args)=>{calls.push(name);return {data:{status:'accepted',recipient:'other@example.test'}};}}};
  const args={client,loadId:'load1',stop:pickup,recipient,files:[file]};
  assert.equal(await reviewMailRequest({...args,statusOnly:true}),'ready');
  assert.deepEqual(calls,['rr_driver_bol_mail_status']);
  assert.equal(await reviewMailRequest({...args,statusOnly:false}),'stale');
  assert.deepEqual(calls,['rr_driver_bol_mail_status','rr-broker-bol']);
  assert.match(documentReviewMessage('bol','ML-1','Pickup').body,/confirm the paperwork is OK/);
});
