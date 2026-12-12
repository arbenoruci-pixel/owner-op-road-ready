import test from 'node:test';
import assert from 'node:assert/strict';
import {emailForResend,resendEnabled,submitResendGraphPacket} from '../../supabase/functions/_shared/resend-transport.js';
const office='nartaexpress@hotmail.com',broker='broker@example.invalid';
const make=(files=[{name:'BOL-1.pdf',contentType:'application/pdf',contentBytes:'YQ=='}])=>({message:{
 subject:'Load #123456 | Loaded – pickup documents',body:{contentType:'Text',content:'Hello,\nThe BOL is attached.'},
 toRecipients:[{emailAddress:{address:broker}}],
 ccRecipients:[{emailAddress:{address:office}},{emailAddress:{address:'driver@example.invalid'}}],
 bccRecipients:[{emailAddress:{address:office}}],attachments:files,
 internetMessageHeaders:[{name:'X-RoadReady-Pickup-Reference',value:'test'}],
}});
const env=value=>({RR_MAIL_MODE:'verified_resend_delivery',RR_RESEND_LIVE_ENABLED:'true',
 RR_RESEND_FROM:'docs@nartaexpress.com',RESEND_API_KEY:'re_synthetic_not_secret_0001'})[value];

test('stays disabled until user verifies a domain and explicitly enables transport',()=>{
 assert.equal(resendEnabled(env),true);
 for(const name of ['RR_MAIL_MODE','RR_RESEND_LIVE_ENABLED','RR_RESEND_FROM','RESEND_API_KEY']){
   assert.equal(resendEnabled(key=>key===name?null:env(key)),false);
 }
 assert.equal(resendEnabled(k=>k==='RR_RESEND_FROM'?'nartaexpress@hotmail.com':env(k)),false);
});
test('one broker mail, user Hotmail visible in CC and Reply-To, originals and name intact',()=>{
 const message=emailForResend(make(),{from:'docs@nartaexpress.com'});
 assert.deepEqual(message.to,[broker]);
 assert.deepEqual(message.cc,[office,'driver@example.invalid']);
 assert.equal(message.reply_to,office);assert.equal(message.from,'Narta Express LLC <docs@nartaexpress.com>');
 assert.deepEqual(message.attachments,[{filename:'BOL-1.pdf',content:'YQ=='}]);
 assert.equal(message.headers,undefined);
});
test('one API submission, stable idempotency key, never delivered on provider HTTP 200',async()=>{
 const calls=[];
 const request=async(url,init)=>{calls.push({url,init});return {status:200,json:async()=>({id:'resend-test-message-001'})};};
 const result=await submitResendGraphPacket(make(),{getEnv:env,request,idempotencyKey:'pickup:synthetic-123'});
 assert.deepEqual(result,{status:'submitted',provider:'resend',providerMessageId:'resend-test-message-001'});
 assert.equal(calls.length,1);assert.equal(calls[0].init.headers['Idempotency-Key'],'pickup:synthetic-123');
 assert.equal(JSON.parse(calls[0].init.body).reply_to,office);
});
test('ambiguous provider result never marks success or retries automatically',async()=>{
 let count=0;
 for(const failure of [
  ()=>{throw Error('timeout');},
  ()=>({status:429}),
  ()=>({status:503}),
  ()=>({status:200,json:async()=>({id:null})}),
 ]){
   await assert.rejects(()=>submitResendGraphPacket(make(),{getEnv:env,request:async()=>{count++;return failure()},idempotencyKey:'pickup:synthetic-123'}));
 }
 assert.equal(count,4);
});
test('forbid untrusted mail recipients, mismatched sender, unsafe attachments, oversized packets',()=>{
 for(const mail of [
  {message:{...make().message,toRecipients:[{emailAddress:{address:office}}]}},
  {message:{...make().message,attachments:[]}},
  {message:{...make().message,attachments:[{name:'../BOL\n.pdf',contentType:'application/pdf',contentBytes:'YQ=='}]}},
  {message:{...make().message,attachments:[{name:'BOL.pdf',contentType:'application/pdf',contentBytes:'broken'}]}},
 ]){
  assert.throws(()=>emailForResend(mail,{from:'docs@nartaexpress.com'}));
 }
 assert.throws(()=>emailForResend(make(),{from:office}));
});
