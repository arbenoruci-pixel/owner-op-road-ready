import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
const domain='@triplettransport.com', brokerEmail='agent'+domain;
const address=address=>({emailAddress:{address}});
const context={loadNumber:'23-1330283',mailAlias:'1330283',brokerEmail,notBefore:'2026-01-01T00:00:00Z'};
const sample={id:'short',isDraft:false,from:address(brokerEmail),sender:address(brokerEmail),
  toRecipients:[address('nartaexpress@hotmail.com'),address('joe'+domain)],
  ccRecipients:[address('team23'+domain),address('afterhours'+domain)],
  subject:'RE: Rate Confirmation for order # 1330283',conversationId:'booking',internetMessageId:'<short@company.com>',
  receivedDateTime:'2026-01-02T12:00:00Z',internetMessageHeaders:[]};
function lookup(rows,ctx=context){
  return createBrokerMailbox({token:'mock',request:async raw=>{
    const url=new URL(raw),query=url.searchParams.get('$search');
    return Response.json(query?{value:rows.filter(m=>m.subject.includes(query.slice(9,-1)))}:
      rows.find(m=>m.id===url.pathname.split('/').at(-1)));
  }}).booking(ctx);
}
test('verified short order wins over tracking bot',async()=>{
  const bot=address('chaintracking'+domain);
  const result=await lookup([sample,{...sample,id:'bot',from:bot,sender:bot,conversationId:'tracking',receivedDateTime:'2026-01-03T00:00:00Z'}]);
  assert.equal(result.thread.messageId,'short');
  assert.deepEqual(result.thread.to,[brokerEmail,'joe'+domain]);
  assert.deepEqual(result.thread.cc,['team23'+domain,'afterhours'+domain]);
});
test('newer full reference keeps team and original reply headers',async()=>{
  const full={...sample,id:'full',subject:'RE: Pickup 23-1330283',conversationId:'pickup',internetMessageId:'<full@company.com>',
    receivedDateTime:'2026-01-03T00:00:00Z'};
  assert.equal((await lookup([sample,{...full,ccRecipients:[]}])).reason,'ambiguous_thread');
  const {thread}=await lookup([sample,full]);
  assert.equal(thread.internetMessageId,full.internetMessageId);
  assert.equal(thread.subject,full.subject);
  assert.deepEqual(thread.cc,['team23'+domain,'afterhours'+domain]);
});
test('no uncertain alias, wrong team, unrelated order, mixed load or external recipient',async()=>{
  assert.equal((await lookup([sample],{...context,mailAlias:null})).mode,'broker');
  for(const fields of [{ccRecipients:[address('team24'+domain)]},{subject:'RE: 24-1330283'},
    {subject:'RE: 13302830'},{subject:'RE: 1330283 + 9999999'},
    {ccRecipients:[...sample.ccRecipients,address('third@example.org')]},
    {internetMessageHeaders:[{name:'Auto-Submitted',value:'auto-replied'}]}])
    assert.equal((await lookup([{...sample,...fields}])).mode,'broker');
});

test('Outlook search and message reads may differ in address casing only',async()=>{
  const actual={...sample,from:address('Agent@TripleTTransport.com'),sender:address('Agent@TripleTTransport.com')};
  const verify=changes=>createBrokerMailbox({token:'mock',request:async raw=>{
    const query=new URL(raw).searchParams.get('$search');
    return Response.json(query?{value:query.includes(context.loadNumber)?[]:[sample]}:{...actual,...changes});
  }}).booking(context);
  const route=await verify({});
  assert.equal(route.thread.messageId,sample.id);
  assert.deepEqual(route.thread.to,[brokerEmail,'joe'+domain]);
  assert.deepEqual(route.thread.cc,['team23'+domain,'afterhours'+domain]);
  for(const change of [{from:address('other'+domain)},{sender:address('other'+domain)},
    {ccRecipients:[]},{conversationId:'different'},{internetMessageId:'<other@example.org>'},
    {internetMessageHeaders:[{name:'Auto-Submitted',value:'auto-replied'}]}])
    assert.equal((await verify(change)).reason,'unverified_team');
});
