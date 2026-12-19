import assert from 'node:assert/strict';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
const addr=address=>({emailAddress:{address}});
const number='12345';
const t={id:'verified-message',subject:'Load Tender for 12345',from:addr('agent@example.com'),toRecipients:[addr('nartaexpress@hotmail.com'),addr('nightdesk@example.com'),addr('tracking@example.com')],ccRecipients:[addr('team@example.com')],replyTo:[],internetMessageId:'<test@example.com>',conversationId:'booking',receivedDateTime:new Date().toISOString(),isDraft:false,hasAttachments:true};
const make=(messages,next=false)=>createBrokerMailbox({token:'test',request:async url=>{
 const u=new URL(url);
 if(u.searchParams.has('$search'))return Response.json({value:messages,...(next?{'@odata.nextLink':'https://graph.microsoft.com/v1.0/me/messages?$skip=40'}:{})});
 return Response.json({...messages.find(m=>u.pathname.endsWith('/'+m.id)),uniqueBody:{contentType:'text',content:'Pickup arranged'}});
}});
let result=await make([t]).requirements(number,'agent@example.com',{includeRoute:true});
assert.equal(result.routeCandidate.mode,'thread');
assert.deepEqual(result.routeCandidate.thread.to,['agent@example.com','nightdesk@example.com']);
assert.deepEqual(result.routeCandidate.thread.cc,['team@example.com']);
assert.equal((await make([t],true).requirements(number,'agent@example.com',{includeRoute:true})).routeCandidate.reason,'incomplete_mailbox');
assert.equal((await make([{...t,ccRecipients:[addr('unknown@outside.com')]}]).requirements(number,'agent@example.com',{includeRoute:true})).routeCandidate.reason,'unverified_team');
assert.equal((await make([{...t,subject:'Load Tender for 112345'}]).requirements(number,'agent@example.com',{includeRoute:true})).routeCandidate.reason,'no_matching_thread');
assert.equal((await make([t]).requirements(number,'agent@example.com')).routeCandidate,undefined);
console.log('PASS: exact team, incomplete search, outside recipient, wrong load, backwards compatibility');
