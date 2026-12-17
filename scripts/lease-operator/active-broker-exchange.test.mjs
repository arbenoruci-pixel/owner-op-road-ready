import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveBooking} from '../../supabase/functions/_shared/broker-booking.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';

const office='nartaexpress@hotmail.com',team='teamtest@intxlog.com',a='alex@intxlog.com',b='beth@intxlog.com';
const driver='assigned@example.org',number='1234567',since='2020-01-01T00:00:00Z';
const addr=address=>({emailAddress:{address}});
const msg=(id,from,seq,patch={})=>({
  id,from:addr(from),sender:addr(from),conversationId:'working',isDraft:false,
  receivedDateTime:new Date(Date.now()-60000+seq*1000).toISOString(),
  internetMessageId:'<'+id+'@'+from.split('@')[1]+'>',
  subject:'RE: [EXTERNAL] Load #1234567 | Loaded – pickup documents',
  toRecipients:[addr(office),addr(team)],ccRecipients:[addr(driver)],...patch,
});
const signed=msg('signed','do-not-reply@intxlog.io',0,{conversationId:'tender',hasAttachments:true,
  subject:'IEL PO 1234567 - Rate Confirmation Signed',toRecipients:[addr(office)],ccRecipients:[addr(team)]});
const first=msg('first',a,1),last=msg('last',b,2,{toRecipients:[addr(office)],ccRecipients:[]});
const select=(rows,email=driver)=>resolveBooking(rows,number,team,since,async()=>'',[],email);
test('latest verified human message anchors the complete working team ahead of an IEL signed rate',async()=>{
  const {thread}=await select([last,first,signed,msg('notice','tracking@intxlog.com',5),msg('own',office,6)]);
  assert.equal(thread.source,'active_exchange');assert.equal(thread.messageId,last.id);
  assert.equal(thread.conversationId,last.conversationId);assert.equal(thread.subject,last.subject);
  assert.deepEqual(thread.to,[team,b]);assert.deepEqual(thread.cc,[a,driver]);
  const mail=nartaEnvelope({message:{roadReadyBrokerThread:thread,toRecipients:[addr(team)],
    subject:'Arrival',body:{contentType:'Text',content:'Arrived'},internetMessageHeaders:[
      {name:'X-RoadReady-Broker-Arrival-Reference',value:'test'}]}});
  assert.deepEqual(mail.to,[team,b]);assert.deepEqual(mail.cc,[a,driver,office]);
  assert.equal(mail.headers['In-Reply-To'],last.internetMessageId);assert.equal(mail.headers.References,last.internetMessageId);
});
test('driver requires a real To/Cc match and exact assignment, never inferred or added from Bcc or a rate',async()=>{
  for(const email of ['', 'other@carrier.test']){
    const {thread}=await select([signed,first],email);
    assert.equal(thread.source,'iel_signed');assert.deepEqual(thread.cc,[]);
  }
  const clean=msg('clean',a,3,{ccRecipients:[],bccRecipients:[addr(driver)]});
  assert.deepEqual((await select([signed,clean])).thread.cc,[]);
  assert.deepEqual((await select([msg('direct',a,4,{toRecipients:[addr(office),addr(team),addr(driver)]})])).thread.cc,[driver]);
});
test('same-load unrelated threads are not merged and machine, forwarded and untrusted headers cannot take over',async()=>{
  const secondary=msg('secondary','dispatch@intxlog.com',0,{conversationId:'older'});
  for(const patch of [{from:addr('someone@other.test')},{sender:addr('relay@other.test')},
    {ccRecipients:[addr('unknown@foreign.test')]},{replyTo:[addr('foreign@other.test')]},
    {subject:'RE: Load #12345678'},{subject:'RE: Load #1234567 / 7744332'},
    {subject:'RE: FW: Load #1234567'},{subject:'Automatic reply: RE: Load #1234567'},
    {subject:'RE: GPS update - Load #1234567'},{isDraft:true},{toRecipients:[addr(team)]},
    {receivedDateTime:'2019-03-04T19:00:00Z'},{internetMessageId:'malformed'}]){
    const {thread}=await select([secondary,first,signed,msg('wrong',b,7,patch)]);
    assert.equal(thread.messageId,first.id);assert.deepEqual(thread.to,[team,a]);assert.deepEqual(thread.cc,[driver]);
  }
});
test('works for other brokers, preserves their same-conversation participants and original rate fallback',async()=>{
  const rep='rep@dispatch.test',desk='desk@dispatch.test',contact='team@dispatch.test';
  const base={toRecipients:[addr(office)],ccRecipients:[addr(contact)]};
  const rate=msg('rate',contact,1,{...base,subject:'Load #1234567 Rate Confirmation',conversationId:'rate'});
  const start=msg('start',desk,2,{...base,subject:'Load #1234567 status'});
  const response=msg('human',rep,3,{...base,subject:'Re: Load #1234567 status'});
  const resolve=rows=>resolveBooking(rows,number,contact,since,async()=>'');
  assert.equal((await resolve([rate,start])).thread.messageId,rate.id);
  const {thread}=await resolve([rate,start,response]);
  assert.equal(thread.messageId,'human');assert.deepEqual(thread.to,[contact,rep]);assert.deepEqual(thread.cc,[desk]);
});
test('mailbox passes the assigned driver and rejects late automatic, changed or failed-auth human lookalikes',async()=>{
  for(const patch of [{internetMessageHeaders:[{name:'Auto-Submitted',value:'auto-replied'}]},
    {internetMessageHeaders:[{name:'Authentication-Results',value:'dmarc=fail action=quarantine'}]},
    {internetMessageHeaders:[],ccRecipients:[addr('other@intxlog.com')]}]){
    const mailbox=createBrokerMailbox({token:'test',request:async url=>{
      const u=new URL(url);
      if(u.searchParams.has('$search'))return Response.json({value:[last,first,signed]});
      assert.ok(u.searchParams.get('$select').includes('internetMessageHeaders'));
      return Response.json(u.pathname.endsWith('/last')?{...last,...patch}:{...first,internetMessageHeaders:[]});
    }});
    const {thread}=await mailbox.booking({loadNumber:number,brokerEmail:team,notBefore:since,driverEmail:driver});
    assert.equal(thread.messageId,'first');assert.deepEqual(thread.cc,[driver]);
  }
});
test('only the anchor and necessary witnesses are read in a 300-message thread',async()=>{
  const rows=Array.from({length:300},(_,i)=>msg('m'+i,i===0?a:b,1,{
    receivedDateTime:new Date(Date.now()-600000+i*1000).toISOString(),
    toRecipients:[addr(office)],ccRecipients:i===0?[addr(team),addr(driver)]:[]}));
  const seen=[];
  const select=verify=>resolveBooking(rows,number,team,since,async()=>' ',[],driver,verify);
  const {thread}=await select(async m=>{seen.push(m.id);return true;});
  assert.deepEqual(seen,['m299','m0']);
  assert.equal(thread.messageId,'m299');assert.deepEqual(thread.cc,[a,driver]);
  const failed=await select(async()=>{throw Error('graph_throttled');});
  assert.deepEqual(failed,{mode:'broker',reason:'mailbox_unavailable'});
  const rejected=await resolveBooking([signed,...rows],number,team,since,async()=>'',[],driver,async m=>m.id!=='m0');
  assert.equal(rejected.thread.source,'iel_signed');assert.deepEqual(rejected.thread.cc,[]);
});
test('older failed witnesses are removed from Reply All without losing a valid current anchor',async()=>{
  const historical=msg('older',a,0),latest=msg('latest',b,1,{ccRecipients:[]});
  const seen=[];
  const route=await resolveBooking([historical,latest,signed],number,team,since,async()=>'',[],driver,async m=>{
    seen.push(m.id);return m.id!=='older';
  });
  assert.deepEqual(seen,['latest','older']);
  assert.equal(route.thread.messageId,latest.id);assert.deepEqual(route.thread.cc,[]);
  let reads=0;
  const storm=await resolveBooking(Array.from({length:300},(_,i)=>msg('bad'+i,a,1)),number,team,since,
    async()=>'',[],driver,async()=>{reads++;return false;});
  assert.equal(storm.reason,'incomplete_mailbox');assert.equal(reads,8);
});
