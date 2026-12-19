import test from 'node:test';
import assert from 'node:assert/strict';
import {rateCandidate,ratePdfEntries} from '../../supabase/functions/_shared/rate-mail-intake.js';
import {extractOperationalQuotes,prepareOperationalRows} from '../../supabase/functions/_shared/broker-operational.js';
import {prepareReviewPatterns} from './core.js';
import {brokerRoutingSummary} from '../../app/operator/brokerRoutingSummary.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';

const contact=address=>({emailAddress:{address}});
const brokerEmail='dispatch@broker.example';
const pdf=(name,id='a')=>({'@odata.type':'#microsoft.graph.fileAttachment',id,name,isInline:false,
  contentType:'application/pdf',size:1234});
test('generic load subject finds underscored RateCons without changing the saved filename',()=>{
  const {mode}=rateCandidate({id:'m',subject:'Load #12345',receivedDateTime:'2026-12-15T13:00:00Z',
    hasAttachments:true,from:contact(brokerEmail),toRecipients:[contact('nartaexpress@hotmail.com')]});
  assert.equal(mode,'filename');
  for(const name of ['Rate Confirmation 12345.pdf','Rate_Confirmation_12345.pdf','RateCon_12345.PDF',
    'Revised_Rate_Confirmation_12345.pdf','Carrier_Confirmation_12345.pdf','RC_12345.pdf']){
    assert.deepEqual(ratePdfEntries([pdf(name),pdf(name)],mode),[{attachmentId:'a',name,size:1234}]);
  }
});
test('underscore matching still excludes billing and unrelated files',()=>{
  for(const name of ['Invoice_12345.pdf','Signed_POD_12345.pdf','Fuel_Receipt_12345.pdf','Proof_of_Delivery_12345.pdf']){
    for(const mode of ['strong','filename'])assert.deepEqual(ratePdfEntries([pdf(name)],mode),[]);
  }
  for(const name of ['Terms_12345.pdf','Rate_Confirmation_12345.png','../RateCon_12345.pdf']){
    assert.deepEqual(ratePdfEntries([pdf(name)],'filename'),[]);
  }
});

test('a same-line greeting preserves requests and matches dispatch classification keys',async()=>{
  for(const [prefix,quote,category] of [
    ['Hello, ','please confirm delivery appointment.','appointment'],
    ['Good evening, ','please notify me when unloaded.','updates'],
    ['Thanks, ','please send the BOL.','loaded_documents'],
    ['Hello team, ','please send the POD.','pod'],
    ['Good morning! ','please verify reefer setpoint -10F.','temperature'],
    ['Thank you, ','if needed, please send the BOL.','loaded_documents'],
    ['Hello, ','do not send the POD.','pod']
  ]){
    const body=prefix+quote;
    const rows=await prepareOperationalRows('broker.example',body);
    assert.equal(rows.length,1,body);
    assert.equal(rows[0].quote,quote);
    assert.equal(rows[0].category,category);
    const [review]=await prepareReviewPatterns([{quote:body}],'broker.example');
    assert.equal(review.quote,body);
    assert.equal(review.key,rows[0].key);
  }
});
test('greeting-only lines, acknowledgments, notification noise and quoted history stay excluded',()=>{
  assert.deepEqual(extractOperationalQuotes('Hello team,\nGood morning!\nThanks for sending the POD.\nThank you.\nView conversation\nOn Tue, Dispatch wrote:\nHello, please send the BOL.'),[]);
});

const thread={subject:'Re: Load #12345',internetMessageId:'<booking@broker.example>',
  messageId:'booking',conversationId:'rate-conversation',receivedAt:'2026-12-15T13:00:00Z',
  sender:'booker@broker.example',to:['booker@broker.example'],cc:[brokerEmail,'nightdesk@broker.example']};
const state={brokerEmail,watchEnabled:true,stale:false,settings:{pod:{mode:'thread',thread}}};
test('verified Reply All preview matches the actual broker To/Cc and the original subject',()=>{
  const envelope=nartaEnvelope({message:{subject:'Delivery',body:{contentType:'Text',content:'Attached.'},
    toRecipients:[contact(brokerEmail)],roadReadyBrokerThread:thread,
    internetMessageHeaders:[{name:'X-RoadReady-Delivery-Review-Reference',value:'synthetic'}]}});
  const preview=brokerRoutingSummary(state);
  assert.equal(preview.mode,'thread');
  assert.equal(preview.subject,envelope.subject);
  assert.deepEqual(preview.to,envelope.to);
  assert.deepEqual(preview.cc,envelope.cc.filter(a=>a!=='nartaexpress@hotmail.com'));
  assert.equal(preview.note,'');
});
test('a stale, uncertain or direct route never advertises broker delivery',()=>{
  for(const reason of ['incomplete_mailbox','mailbox_unavailable','no_matching_thread','ambiguous_thread','unverified_team']){
    assert.equal(brokerRoutingSummary({...state,reason}),null);
  }
  for(const patch of [{stale:true},{watchEnabled:false},{brokerEmail:null},{settings:{}},
    {settings:{pod:{mode:'broker',thread}}},{settings:{pod:{mode:'thread'}}}]){
    assert.equal(brokerRoutingSummary({...state,...patch}),null);
  }
  for(const patch of [{messageId:''},{conversationId:''},{internetMessageId:'bad'},{source:'confirmed_arrival'}]){
    assert.equal(brokerRoutingSummary({...state,settings:{pod:{mode:'thread',thread:{...thread,...patch}}}}),null);
  }
});
