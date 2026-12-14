import test from 'node:test';
import assert from 'node:assert/strict';
import {identifyBrokerMail,createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
const when='2026-12-12T18:00:00Z';
const msg=(id,subject,sender,more={})=>({id,subject,from:{emailAddress:{address:sender}},receivedDateTime:when,...more});
const loads=[{id:'first',number:'123456',brokerEmail:'dispatch@broker.example'},{id:'second',number:'987654',brokerEmail:'ops@other.example'}];
test('background metadata only matches a unique active load and flags unfamiliar senders',()=>{
  const result=identifyBrokerMail([
    msg('a','Load #123456','tracking@broker.example'),msg('a','Load #123456','tracking@broker.example'),
    msg('b','Load #123456','outsider@example.invalid'),msg('c','Load #9123456','tracking@broker.example'),
    msg('d','Loads 123456 and 987654','tracking@broker.example'),msg('e','Load #123456','nartaexpress@hotmail.com'),
    msg('f','Load #123456','tracking@broker.example',{isDraft:true})
  ],loads);
  assert.deepEqual(result.map(r=>[r.messageId,r.loadId,r.senderMatched]),[['a','first',true],['b','first',false]]);
  assert.equal(result.some(r=>Object.hasOwn(r,'body')),false);
});
test('recent monitoring requests metadata and a short preview, not full message bodies',async()=>{
  const urls=[];
  const reader=createBrokerMailbox({token:'synthetic',request:async url=>{
    urls.push(url);return Response.json({value:[msg('a','Load #123456','tracking@broker.example')]});
  }});
  const rows=await reader.recent('2026-12-12T17:00:00Z','2026-12-12T19:00:00Z',loads);
  assert.equal(rows.length,1);assert.equal(urls.length,1);assert.match(urls[0],/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\?/);
  assert.match(new URL(urls[0]).searchParams.get('$select'),/bodyPreview/);
  assert.doesNotMatch(new URL(urls[0]).searchParams.get('$select'),/uniqueBody|(?:^|,)body(?:,|$)/i);
});
test('partial pagination and non-Graph URLs cannot yield a successful coverage claim',async()=>{
  const reader=createBrokerMailbox({token:'synthetic',request:async()=>Response.json({value:[], '@odata.nextLink':'https://example.invalid/steal'})});
  await assert.rejects(()=>reader.recent(when,when,loads),/graph_url/);
});
test('manual broker review reads unique body without requiring attachments',async()=>{
  const reader=createBrokerMailbox({token:'synthetic',request:async url=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/messages'))return Response.json({value:[msg('a','Load #123456','tracking@broker.example',{hasAttachments:false})]});
    return Response.json({...msg('a','Load #123456','tracking@broker.example'),uniqueBody:{contentType:'text',content:'Tracking required.'}});
  }});
  assert.equal((await reader.requirements('123456','dispatch@broker.example')).sources[0].body,'Tracking required.');
});

test('known tracking vendor can identify a load number in the preview, but unknown senders cannot',()=>{
  const input={bodyPreview:'Load Track Created: Action Required. Broker requested your driver to track the load 123456 using the tracking app.'};
  assert.equal(identifyBrokerMail([msg('tracking','Load Track request','noreply@truckertools.com',input)],loads)[0].loadId,'first');
  assert.equal(identifyBrokerMail([msg('fake','Load Track request','noreply@truckertools.com.evil.invalid',input)],loads).length,0);
  assert.equal(identifyBrokerMail([msg('ambiguous','Load Track request','noreply@truckertools.com',{bodyPreview:'Load 123456 and Load 987654'})],loads).length,0);
});

test('operational source preserves the entire plain uniqueBody and rejects preview or truncated substitutes',async()=>{
 const item={loadId:'first',loadNumber:'123456',brokerEmail:'dispatch@broker.example',sender:'dispatch@broker.example',messageId:'whole-source'};
 const body="Please provide driver's name.\nAlso his phone number?";
 const read=uniqueBody=>createBrokerMailbox({token:'synthetic',request:async(url,opts)=>{
  assert.match(opts.headers.Prefer,/outlook.body-content-type="text"/);
  return Response.json({...msg('whole-source','Load #123456','dispatch@broker.example',{isDraft:false,hasAttachments:false}),
   bodyPreview:"Please provide driver's name.",uniqueBody});
 }}).operationalSource(item);
 assert.equal(await read({contentType:'text',content:body}),body);
 await assert.rejects(()=>read(undefined),/operational_source/);
 await assert.rejects(()=>read({contentType:'html',content:"Please provide driver's name.<span hidden>Also his phone?</span>"}),/operational_source/);
 await assert.rejects(()=>read({contentType:'text',content:'x'.repeat(24001)}),/operational_source/);
});
