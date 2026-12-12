import test from 'node:test';
import assert from 'node:assert/strict';
import {nartaEnvelope,nartaSender,submitNartaMail} from '../../supabase/functions/_shared/domain-mail.js';
const sender='docs@nartaexpress.com',office='nartaexpress@hotmail.com';
const credentials={enabled:true,sender,key:'re_synthetic_key_123456789'};
const packet=(to='broker@example.com')=>({message:{
  subject:'[RoadReady TEST] Load 1 BOL',
  body:{contentType:'Text',content:'Synthetic only'},
  toRecipients:[{emailAddress:{address:to}}],
  ccRecipients:[{emailAddress:{address:'driver@example.com'}}],
  attachments:[{name:'BOL-Test.pdf',contentType:'application/pdf',contentBytes:'JVBERi0='}]
}});
test('verified domain and CC office with driver on broker packet',()=>{
 const p=nartaEnvelope(packet());
 assert.equal(p.from,'Narta Express LLC <'+sender+'>');
 assert.deepEqual(p.to,['broker@example.com']);
 assert.deepEqual(p.cc.sort(),[office,'driver@example.com'].sort());
 assert.equal(p.reply_to,office);
 assert.equal(p.attachments[0].filename,'BOL-Test.pdf');
});
test('private BCC recipients remain hidden while Hotmail is visibly CCed',()=>{
 const p=packet();
 p.message.bccRecipients=[{emailAddress:{address:'hidden@example.com'}},{emailAddress:{address:office}}];
 const out=nartaEnvelope(p);
 assert.deepEqual(out.bcc,['hidden@example.com']);
 assert.ok(out.cc.includes(office));
 assert.ok(!out.cc.includes('hidden@example.com'));
});
test('login and invitation secrets are never copied to the office',()=>{
 for(const subject of ['Your RoadReady sign-in code','Invitation to MyLoad Company Control']){
   const m=packet('driver@example.com');
   m.message.subject=subject;
   m.message.ccRecipients=[];
   m.message.attachments=[];
   const safe=nartaEnvelope(m);
   assert.deepEqual(safe.to,['driver@example.com']);
   assert.equal(safe.cc,undefined);
   assert.equal(safe.bcc,undefined);
   m.message.ccRecipients=[{emailAddress:{address:office}}];
   assert.throws(()=>nartaEnvelope(m),/private_auth_copies/);
 }
});
test('office-only notice cannot duplicate CC office',()=>{
 const p=nartaEnvelope(packet(office));
 assert.deepEqual(p.to,[office]);assert.deepEqual(p.cc,['driver@example.com']);
});
test('recipient and attachment attacks fail closed',()=>{
 assert.throws(()=>nartaEnvelope(packet('wrong@bad')),/invalid_recipient/);
 const p=packet();p.message.attachments[0].name='../bad.pdf';
 assert.throws(()=>nartaEnvelope(p),/invalid_attachment/);
});
test('credential can only come from private grant',async()=>{
 assert.deepEqual(await nartaSender(async(name,args)=>{
   assert.equal(name,'rr_company_resend_invoice_grant');assert.deepEqual(args,{});
   return credentials;
 }),credentials);
 await assert.rejects(()=>nartaSender(async()=>null),/unavailable/);
});
test('provider accepted means submitted and request remains idempotent',async()=>{
 const r=await submitNartaMail(packet(),credentials,async(url,init)=>{
   assert.equal(url,'https://api.resend.com/emails');
   assert.equal(init.headers['Idempotency-Key'],'rr-pickup-abcdefgh');
   assert.equal(JSON.parse(init.body).reply_to,office);
   return {status:200,json:async()=>({id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'})};
 },'rr-pickup-abcdefgh');
 assert.equal(r.status,202);assert.equal(r.provider,'resend');
 assert.equal(r.providerMessageId,'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
});
test('explicit rate limits can retry, unknown delivery cannot be blindly retried',async()=>{
 const rejected={status:429};
 assert.equal(await submitNartaMail(packet(),credentials,async()=>rejected,'rr-bol-abcdefgh'),rejected);
 await assert.rejects(()=>submitNartaMail(packet(),credentials,async()=>{throw Error('lost')},'rr-bol-abcdefgh'),/delivery_unknown/);
 await assert.rejects(()=>submitNartaMail(packet(),credentials,async()=>({status:200,json:async()=>({})}),'rr-bol-abcdefgh'),/delivery_unknown/);
});
