import assert from 'node:assert/strict';
import {createBrokerMailbox} from '../supabase/functions/_shared/broker-mail-match.js';
const person=address=>({emailAddress:{address}});
const highway=person('no-reply@highway.com'),broker=person('team@example.com');
const context={loadNumber:'1611342',brokerEmail:'team@example.com',notBefore:'2026-01-01T00:00:00Z'};
const original={id:'a',conversationId:'c',internetMessageId:'<a@geopod-ismtpd-123>',
  receivedDateTime:'2026-01-02T00:00:00Z',subject:'Example Rate Confirmation for order: 1611342',
  from:highway,sender:highway,isDraft:false,toRecipients:[person('nartaexpress@hotmail.com')],ccRecipients:[broker]};
async function route(rows,headers=[],patch={}){
  return createBrokerMailbox({token:'test',request:async url=>new Response(JSON.stringify(
    url.includes('$search')||url.includes('%24search')?{value:rows}:
      {...rows.find(r=>url.includes('/messages/'+encodeURIComponent(r.id)+'?')),internetMessageHeaders:headers,...patch}))}).booking(context);
}
const newer={...original,id:'b',conversationId:'d',internetMessageId:'<b@geopod-ismtpd-38>',receivedDateTime:'2026-01-02T00:01:00Z'};
const {thread}=await route([original,newer]);
assert.equal(thread.source,'highway_tender');
assert.equal(thread.messageId,'b');
assert.deepEqual(thread.to,[context.brokerEmail]);
assert.deepEqual(thread.cc,[]);
const group={...original,ccRecipients:[broker,person('ops@example.com')],replyTo:[highway]};
assert.deepEqual((await route([group])).thread.cc,['ops@example.com']);
assert.equal((await route([group,newer])).reason,'ambiguous_thread');
for(const change of [{ccRecipients:[]},{ccRecipients:[broker,person('outsider@other.com')]},
  {sender:broker},{isDraft:true},{subject:original.subject+'0'},{toRecipients:[]},
  {receivedDateTime:'2025-01-01T00:00:00Z'},{from:person('fake@highway.com')}]){
  assert.equal((await route([{...original,...change}])).mode,'broker');
}
assert.equal((await route([original],[{name:'Authentication-Results',value:'dmarc=fail'}])).mode,'broker');
assert.equal((await route([original],[],{ccRecipients:[]})).mode,'broker');
const human={...newer,from:broker,sender:broker,ccRecipients:[],subject:'Re: Load #1611342'};
assert.equal((await route([original,human])).thread.source,'active_exchange');
