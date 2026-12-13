import test from 'node:test';
import assert from 'node:assert/strict';
import {threadFromMessage,routeBrokerMail,threadKey,routedBrokerMail} from '../../supabase/functions/_shared/broker-thread.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';
const contact=address=>({emailAddress:{address}});
const message={id:'synthetic-message',internetMessageId:'<example.123@broker.example>',
  subject:'Load #123456',from:contact('dispatch@broker.example'),
  toRecipients:[contact('nartaexpress@hotmail.com'),contact('tracking@broker.example')],
  ccRecipients:[contact('chain@broker.example'),contact('tracking@broker.example')],
  bccRecipients:[contact('hidden@example.invalid')]};
const load='123456',broker='dispatch@broker.example';
test('Reply All derives only visible envelope recipients and preserves original thread',async()=>{
  const thread=threadFromMessage(message,load,broker);
  assert.deepEqual(thread.to,[broker,'tracking@broker.example']);
  assert.deepEqual(thread.cc,['chain@broker.example']);
  assert.match(await threadKey(thread),/^[a-f0-9]{64}$/);
  const mail={message:{subject:'Delivered',body:{contentType:'Text',content:'POD attached for load 123456'},
    toRecipients:[contact(broker)],ccRecipients:[contact('driver@example.invalid')],
    internetMessageHeaders:[{name:'X-RoadReady-Delivery-Review-Reference',value:'synthetic-job'}]}};
  const envelope=nartaEnvelope(routeBrokerMail(mail,{mode:'thread',thread}));
  assert.deepEqual(envelope.to,[broker,'tracking@broker.example']);
  assert.deepEqual(envelope.cc,['chain@broker.example','driver@example.invalid','nartaexpress@hotmail.com']);
  assert.equal(envelope.subject,'Re: Load #123456');
  assert.equal(envelope.headers['In-Reply-To'],message.internetMessageId);
  assert.equal(envelope.headers.References,message.internetMessageId);
  assert.equal(envelope.reply_to,'nartaexpress@hotmail.com');
  assert.doesNotMatch(JSON.stringify(envelope),/hidden@example/);
  assert.equal(nartaEnvelope(routeBrokerMail(mail,{mode:'broker'})).subject,'Delivered');
});
test('Reply-To takes precedence over From; stale or injected mail cannot become a routing candidate',()=>{
  const t=threadFromMessage({...message,replyTo:[contact('afterhours@broker.example')]},load,broker);
  assert.equal(t.to[0],'afterhours@broker.example');
  assert.equal(threadFromMessage({...message,subject:'Load #9123456'},load,broker),null);
  assert.equal(threadFromMessage({...message,from:contact('dispatch@broker.example.evil.invalid')},load,broker),null);
  assert.equal(threadFromMessage({...message,internetMessageId:'<ok@example.invalid>\r\nBcc: other@example.invalid'},load,broker),null);
  assert.equal(threadFromMessage({...message,isDraft:true},load,broker),null);
  assert.throws(()=>routeBrokerMail({message:{}},null),/broker_route_unavailable/);
});
test('Thread routing uses only the service snapshot and preserves the direct legacy mode',async()=>{
  const args=[];const mail={message:{subject:'Original'}};
  const result=await routedBrokerMail(async(name,input)=>{args.push({name,input});return {mode:'broker'};},
    mail,{loadId:'load',jobId:'job',event:'pod',recipient:broker,startedParts:1});
  assert.equal(result,mail);assert.equal(args[0].name,'rr_broker_mail_route_snapshot');
  assert.equal(args[0].input.p_started_parts,1);
});
test('A thread cannot be applied to authentication or factoring emails',()=>{
  const thread=threadFromMessage(message,load,broker);
  const mail={message:{subject:'Your RoadReady sign-in code',body:{contentType:'Text',content:'private'},toRecipients:[contact(broker)]}};
  assert.throws(()=>nartaEnvelope(routeBrokerMail(mail,{mode:'thread',thread})),/invalid_thread_scope/);
});
