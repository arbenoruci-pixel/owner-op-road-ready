import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticBrokerMail} from '../../supabase/functions/_shared/broker-thread-route.js';
import {nartaEnvelope,nartaOffice} from '../../supabase/functions/_shared/domain-mail.js';
import {dispatchBrokerHold} from '../../supabase/functions/_shared/broker-hold.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
import {runAutoRateImport} from '../../supabase/functions/_shared/rate-auto-import.js';
import {verifiedRoute,domainGrant,providerReply,resendUrl} from '../../scripts/lease-operator/narta-test-adapter.mjs';
const uid=()=>crypto.randomUUID(),addr=address=>({emailAddress:{address}});
const broker='rep@company.example', loadNumber='4652123';
const base={loadId:uid(),jobId:uid(),event:'pickup_arrival',recipient:broker};
const verified=verifiedRoute(broker,loadNumber);
const payload={message:{toRecipients:[addr(broker)],subject:'Pickup',body:{contentType:'Text',content:'Driver-only evidence'},
  attachments:[{name:'paper.pdf',contentType:'application/pdf',contentBytes:'QUJD'}]}};
function fixture(result,{snapshot=verified,fail=false}={}){
  const alerts=[],submitted=[],history=[];
  let held=false,claimed=false;
  const call=async(name,arg)=>{
    history.push(name);
    if(name==='rr_broker_auto_route_context')return held?{mode:'held'}:{mode:'resolve',brokerEmail:broker,loadNumber};
    if(name==='rr_broker_mail_route_store')return true;
    if(name==='rr_broker_mail_route_snapshot')return snapshot;
    if(name==='rr_broker_hold_record'){held=true;alerts.push(arg);return true;}
    if(name==='rr_broker_hold_claim'){
      if(claimed)return null;
      claimed=true;
      return {jobId:arg.p_job_id||base.jobId,event:arg.p_event||base.event,loadNumber,label:alerts[0].p_label,reason:alerts[0].p_reason,claim:uid()};
    }
    if(name==='rr_company_resend_invoice_grant')return domainGrant;
    if(name==='rr_broker_hold_finish'){submitted.push(arg.p_provider);return true;}
    throw Error(name);
  };
  const staff=[];
  const deps={brokerMailbox:{booking:async()=>{if(result instanceof Error)throw result;return result;}},
    request:async(url,init)=>{assert.equal(url,resendUrl);staff.push([JSON.parse(init.body),init.headers['Idempotency-Key']]);
      return fail?new Response(null,{status:503}):providerReply();}};
  return {run:(ctx=base)=>automaticBrokerMail(call,payload,ctx,deps),alerts,staff,submitted,history,
    retry:()=>{claimed=false;return dispatchBrokerHold(call,deps);}};
}
test('newly verified Reply All preserves parent, booking subject, team and document',async()=>{
  const f=fixture(verified),out=nartaEnvelope(await f.run());
  assert.equal(out.subject,verified.thread.subject);
  assert.equal(out.headers['In-Reply-To'],verified.thread.internetMessageId);
  assert.equal(out.headers.References,verified.thread.internetMessageId);
  assert.deepEqual(out.cc,[...verified.thread.cc,nartaOffice]);
  assert.equal(out.attachments.length,1);assert.equal(f.staff.length,0);
});
for(const event of ['pickup_arrival','pickup_documents','delivery_arrival','pod']){
 test(event+' holds before freeze on missing, ambiguous or unavailable mailbox, notifying only the owner once',async()=>{
  for(const reason of ['no_matching_thread','ambiguous_thread','incomplete_mailbox','mailbox_unavailable','unverified_team']){
    const f=fixture(reason==='mailbox_unavailable'?Error('timeout'):{mode:'broker',reason});
    for(let i=0;i<2;i++)await assert.rejects(f.run({...base,event}),/broker_mail_held/);
    assert.equal(f.alerts.length,1);assert.equal(f.alerts[0].p_reason,reason);
    assert.equal(f.history.includes('rr_broker_mail_route_snapshot'),false);
    assert.equal(f.staff.length,1);
    const [alert,key]=f.staff[0];
    assert.deepEqual(alert.to,[nartaOffice]);assert.equal(alert.cc,undefined);assert.equal(alert.bcc,undefined);
    assert.equal(alert.attachments,undefined);assert.ok(!JSON.stringify(alert).includes(broker));
    assert.doesNotMatch(alert.text,/Driver-only/);assert.match(alert.subject,/4652123/);
    assert.equal(key,'rr-broker-hold-'+event+'-'+base.jobId);assert.ok(f.submitted[0]);
  }
 });
}
test('alert provider rejection leaves private card and a stable office retry, never an external email',async()=>{
 const f=fixture({mode:'broker',reason:'no_matching_thread'},{fail:true});
 await assert.rejects(f.run(),/broker_mail_held/);await f.retry();
 assert.deepEqual(f.submitted,[null,null]);assert.deepEqual(f.staff[0],f.staff[1]);assert.deepEqual(f.staff[0][0].to,[nartaOffice]);
});
test('old standalone and invalid or downgraded snapshots cannot authorize provider submission',async()=>{
 for(const snapshot of [{mode:'broker'},{mode:'held'},null,...[{conversationId:''},{messageId:null},{internetMessageId:'x'},{source:'confirmed_arrival'}].map(x=>({mode:'thread',thread:{...verified.thread,...x}}))]){
   const f=fixture(verified,{snapshot});await assert.rejects(f.run(),/broker_mail_held/);assert.equal(f.alerts.length,1);
 }
 for(const name of ['Pickup-Reference','BOL-Reference','Broker-Arrival-Reference','Arrival-Reference','Delivery-Review-Reference','Broker-Driver-Name','Lumper-Request']){
   assert.throws(()=>nartaEnvelope({message:{...payload.message,internetMessageHeaders:[{name:'X-RoadReady-'+name,value:'job'}]}}),/broker_thread_required/);
 }
});
test('unverified third-party portal copies and a tracking bot do not establish a broker conversation',async()=>{
 const rows=['no-reply@highway.com','no-reply@highway.com','chaintracking@company.example'].map((email,i)=>({
   id:'x'+i,subject:'Rate Confirmation for order # '+loadNumber,conversationId:'c'+i,
   internetMessageId:'<id'+i+'@example.test>',isDraft:false,receivedDateTime:new Date().toISOString(),
   from:addr(email),toRecipients:[addr(nartaOffice)],ccRecipients:[addr(broker)]}));
 const mailbox=createBrokerMailbox({token:'mock',request:async()=>Response.json({value:rows})});
 const route=await mailbox.booking({loadNumber,brokerEmail:broker,notBefore:'2020-01-01T00:00:00Z'});
 assert.equal(route.mode,'broker');assert.equal(route.reason,'no_matching_thread');
});
test('automatic import asks for a verified route only after the exact original is assigned',async()=>{
 const bytes=new Uint8Array([65]),sha256='a'.repeat(64),id=uid(),lease=uid();
 const ctx={loadId:base.loadId,loadNumber,brokerEmail:broker};
 for(const linked of [true,false]){
   const calls=[];
   await runAutoRateImport({lease,intake:{read:async()=>({bytes,hash:sha256})},
     adapter:{booking:async input=>{assert.deepEqual(input,ctx);return verified;}},
     request:async()=>Response.json({sha256,broker:'Example',brokerEmail:broker,loadNumber,fields:{steps:[{kind:'pickup'}]}}),
     call:async(name,args)=>{
       calls.push(name);
       if(name==='rr_rate_auto_claim')return {id,sha256,size:1,ticket:'f'.repeat(64)};
       if(name==='rr_broker_imported_context'){assert.deepEqual(args,{p_file:id,p_lease:lease});return linked?ctx:null;}
       return true;
     }});
   assert.deepEqual(calls,['rr_rate_auto_claim','rr_rate_auto_result','rr_broker_imported_context',...(linked?['rr_broker_mail_route_store']:[])]);
 }
});
