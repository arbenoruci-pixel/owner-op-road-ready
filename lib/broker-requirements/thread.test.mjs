import test from 'node:test';
import assert from 'node:assert/strict';
import {threadFromMessage,routeBrokerMail,threadKey,routedBrokerMail,chooseAutomaticThread} from '../../supabase/functions/_shared/broker-thread.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';
const contact=address=>({emailAddress:{address}});
const message={id:'synthetic-message',internetMessageId:'<example.123@broker.example>',
  subject:'Load #123456',conversationId:'booking-1',receivedDateTime:'2026-12-12T18:00:00Z',from:contact('dispatch@broker.example'),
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

test('a newer standalone Chain notification cannot replace the booked Reply All team',()=>{
  const tender=threadFromMessage({...message,subject:'Re: Load Tender for 123456',conversationId:'booking',receivedDateTime:'2026-12-12T18:26:25Z'},load,broker);
  const direct=threadFromMessage({...message,id:'later-single',subject:'Re: Load Tender for 123456',conversationId:'booking',
    receivedDateTime:'2026-12-12T18:28:00Z',toRecipients:[contact('nartaexpress@hotmail.com')],ccRecipients:[]},load,broker);
  const notice=threadFromMessage({...message,id:'chain-notice',subject:'Re: Load #123456',conversationId:'notification',
    receivedDateTime:'2026-12-12T18:48:25Z',from:contact('chain@broker.example'),toRecipients:[contact('nartaexpress@hotmail.com')],ccRecipients:[]},load,broker);
  const selected=chooseAutomaticThread({candidates:[notice,direct,tender]});
  assert.equal(selected.mode,'thread');assert.equal(selected.thread.conversationId,'booking');
  assert.deepEqual(selected.thread.to,[broker,'tracking@broker.example']);
  assert.deepEqual(selected.thread.cc,['chain@broker.example']);
  assert.equal(chooseAutomaticThread({candidates:[tender],incomplete:true}).reason,'incomplete_mailbox');
  assert.equal(chooseAutomaticThread({candidates:[tender,{...tender,conversationId:'other-booking',cc:['different@broker.example']}]}).reason,'ambiguous_thread');
  assert.equal(threadFromMessage({...message,toRecipients:[contact('different-carrier@example.invalid')]},load,broker),null);
});

test('rate confirmation contact is always retained, even if a different team member sent the thread',()=>{
  const t=threadFromMessage({...message,from:contact('booker@broker.example')},load,broker);
  const envelope=nartaEnvelope(routeBrokerMail({message:{subject:'POD',body:{contentType:'Text',content:'POD attached'},
    toRecipients:[contact(broker)],internetMessageHeaders:[{name:'X-RoadReady-Delivery-Review-Reference',value:'synthetic-job'}]}},{mode:'thread',thread:t}));
  assert.deepEqual(envelope.to,[broker,'booker@broker.example','tracking@broker.example']);
});
test('other broker domains and generic shared mailbox domains cannot leak documents',()=>{
  const bad=threadFromMessage({...message,toRecipients:[contact('nartaexpress@hotmail.com'),contact('other@competitor.invalid')]},load,broker);
  assert.equal(chooseAutomaticThread({candidates:[bad]}).reason,'unverified_team');
  assert.equal(threadFromMessage({...message,from:contact('dispatch@competitor.invalid')},load,broker),null);
  assert.equal(threadFromMessage({...message,from:contact('other@gmail.com')},load,'broker@gmail.com'),null);
});

test('split Outlook tender and reply conversations with the same verified team are safely equivalent',()=>{
 const original=threadFromMessage({...message,id:'original',conversationId:'initial',subject:'Load Tender for 123456 (FL to NJ)',
   receivedDateTime:'2026-12-11T16:32:36Z',toRecipients:[contact('nartaexpress@hotmail.com')],
   ccRecipients:[contact('tracking@broker.example'),contact('chain@broker.example')]},load,broker);
 const reply=threadFromMessage({...message,id:'reply',conversationId:'reply',subject:'Re: [External Msg]: RE: Load Tender for 123456 (FL to NJ)',
   receivedDateTime:'2026-12-13T00:26:25Z',toRecipients:[contact('nartaexpress@hotmail.com'),contact('tracking@broker.example'),contact('chain@broker.example')],ccRecipients:[]},load,broker);
 const selected=chooseAutomaticThread({candidates:[original,reply]});
 assert.equal(selected.mode,'thread');
 assert.equal(selected.thread.messageId,'reply');
 assert.deepEqual(selected.thread.to,[broker,'tracking@broker.example','chain@broker.example']);
 assert.equal(chooseAutomaticThread({candidates:[original,{...reply,to:[broker,'tracking@broker.example']}]}).reason,'ambiguous_thread');
 assert.equal(chooseAutomaticThread({candidates:[original,{...reply,subject:'Re: Load Tender for 123456 (TX to NJ)'}]}).reason,'ambiguous_thread');
});
