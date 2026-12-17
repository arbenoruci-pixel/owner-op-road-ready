import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveBooking,rateContact} from '../../supabase/functions/_shared/broker-booking.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';
import {handleArrivalPodMail} from '../../supabase/functions/rr-arrival-pod-mail/worker.js';
import {project} from '../../supabase/functions/_shared/operator-outlook.js';
const address=address=>({emailAddress:{address}});
const broker='teamtester@intxlog.com',office='nartaexpress@hotmail.com',rep='ajtester@intxlog.com';
const msg=(id,subject,from='do-not-reply@intxlog.io')=>({id,conversationId:id,from:address(from),isDraft:false,
  internetMessageId:'<'+id+'@intxlog.io>',receivedDateTime:new Date().toISOString(),toRecipients:[address(office)],
  ccRecipients:[address(broker)],hasAttachments:true,subject:'IEL PO 1234567 - '+subject});
const signed=msg('signed','Rate Confirmation Signed'),second=msg('sheet','Carrier Info Sheet');
const resolve=(rows,read=async()=> 'Regards, Andrew Tester '+rep,prior=[])=>resolveBooking(rows,'1234567',broker,'2020-01-01T00:00:00Z',read,prior);
test('IEL exact signed booking, corroborated dispatch contact and no bot',async()=>{
  const route=await resolve([second,signed]);assert.equal(rateContact(signed,'1234567'),broker);
  assert.equal(rateContact(signed,'123456'), '');assert.deepEqual(route.thread.to,[broker]);
  assert.deepEqual(route.thread.cc,[rep]);assert.equal(route.thread.internetMessageId,signed.internetMessageId);
  assert.deepEqual((await resolve([signed])).thread.cc,[]);
  assert.deepEqual((await resolve([signed,second],async m=>'Regards, Andrew Tester '+(m===signed?rep:'evil@somewhere.test'))).thread.cc,[]);
  for(const patch of [{from:address('do-not-reply@spoof.test')},{ccRecipients:[]},{isDraft:true},{subject:'IEL PO 12345678 - Rate Confirmation Signed'}])
    assert.equal((await resolve([{...signed,...patch},second])).thread,undefined);
});
test('same booking retains earlier team, excludes unrelated, hidden and no-reply recipients',async()=>{
  const a=msg('m1','Rate Confirmation',rep);
  const b={...msg('m2','Rate Confirmation','jane@intxlog.com'),conversationId:a.conversationId,
    ccRecipients:[address('dispatch@intxlog.com'),address('no-reply@intxlog.com')],bccRecipients:[address('blind@intxlog.com')]};
  const c=msg('m3','GPS update','unknown@intxlog.com');
  const {thread}=await resolve([a,b,c]);assert.deepEqual([...thread.to,...thread.cc].sort(),[rep,broker,'jane@intxlog.com','dispatch@intxlog.com'].sort());
  assert.equal((await resolve([a,{...c,subject:a.subject}])).reason,'ambiguous_thread');
});
test('only the confirmed broker arrival can anchor an outbound-only thread',async()=>{
  const prior=[{subject:'Narta Express | Arrived at pickup 1 | Load #1234567',id:'job1'}];
  const m={...signed,subject:prior[0].subject,from:address('docs@nartaexpress.com'),internetMessageId:'<abc@email.amazonses.com>',toRecipients:[address(broker)],ccRecipients:[address(office)]};
  assert.equal((await resolve([m],async()=>'Reference: RR-BROKER-ARRIVAL-job1',prior)).thread.arrivalId,'job1');
  assert.equal((await resolve([m],async()=>'Reference: RR-BROKER-ARRIVAL-job2',prior)).thread,undefined);
});
test('arrival, pickup and delivery reply to same real message with office copy',async()=>{
  const route=await resolve([signed,second]);
  for(const purpose of ['Broker-Arrival','Pickup','Delivery-Review','BOL']){
    const m=nartaEnvelope({message:{subject:'arrival',body:{contentType:'Text',content:'Hi'},roadReadyBrokerThread:route.thread,
      toRecipients:[address(broker)],internetMessageHeaders:[{name:'X-RoadReady-'+purpose+'-Reference',value:'job'}]}});
    assert.deepEqual(m.to,[broker]);assert.deepEqual(m.cc,[rep,office]);
    assert.equal(m.headers['In-Reply-To'],signed.internetMessageId);assert.equal(m.headers.References,signed.internetMessageId);
  }
});
const id=()=>crypto.randomUUID();
async function simulate(count,payer,oversize=false){
  const route=await resolve([signed,second]),stopKey='a'.repeat(32)+'-1',loadId=id(),actor=id(),jobId=id(),claim=id(),provider=id();
  const original={name:'doc.pdf',size:1,sha256:'2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881',mime:'application/pdf',backend:'database',bytes:'eA=='};
  const documents=Array.from({length:count},()=>({...original,id:id(),stopKey,stopLabel:'Delivery 1'}));
  const status=[],sent=[];
  const job={status:'preparing',claim,jobId,loadNumber:'1234567',label:'Delivery 1',stop:{kind:'delivery'},recipient:broker,documents,purpose:'delivery_review',packetMode:true,
    ...(payer?{lumper:{...original,id:id(),stopKey,payer,amountCents:12450,requestId:id(),size:oversize?18000000:1}}:{})};
  const req=new Request('https://example.invalid',{method:'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify({loadId,stopKey,
    recipient:broker,documentIds:documents.map(x=>x.id),purpose:'delivery_review',statusOnly:false})});
  const result=await handleArrivalPodMail(req,{getEnv:k=>k==='SUPABASE_URL'?project:'sample',request:async(url,opt)=>{
    const param=opt.body&&JSON.parse(opt.body);
    if(url===project+'/auth/v1/user')return Response.json({id:actor});
    if(url===project+'/rest/v1/rpc/rr_claim_arrival_pod_mail')return Response.json(job);
    if(url===project+'/rest/v1/rpc/rr_advance_arrival_pod_mail'){status.push(param);return Response.json(true);}
    if(url.endsWith('/rr_broker_auto_route_context')||url.endsWith('/rr_broker_mail_route_snapshot'))return Response.json(route);
    if(url.endsWith('/rr_company_resend_invoice_grant'))return Response.json({enabled:true,sender:'docs@nartaexpress.com',key:'re_simulatedtoken'});
    if(url==='https://api.resend.com/emails'){sent.push(param);return Response.json({id:provider});}
    throw Error('unexpected mocked request');
  }});
  return {sent,status,provider,result:await result.json()};
}
test('nine files / 29 PODs plus carrier or broker receipt, one provider request and one keyed receipt',async()=>{
  for(const [count,payer] of [[9,null],[9,'carrier'],[29,'broker']]){
    const {sent,status,result,provider}=await simulate(count,payer);
    assert.equal(result.status,'accepted');assert.equal(sent.length,1);assert.equal(sent[0].attachments.length,count+(payer?1:0));
    assert.equal(sent[0].text.includes('revised rate confirmation'),payer==='carrier');assert.equal(status.at(-1).p_provider_id,provider);
    assert.deepEqual(status.map(a=>a.p_status),['sending','accepted']);assert.equal(sent[0].headers['In-Reply-To'],signed.internetMessageId);
  }
});
test('over budget is held with no partial send',async()=>{
  for(const args of [[30,null],[9,'carrier',true]]){
    const {result,sent}=await simulate(...args);
    assert.equal(result.status,'attachment_limit');assert.equal(sent.length,0);
  }
});

test('eRate attachment breaks a tie only for a unique assigned sender and matching team',async()=>{
  const a=msg('pdf','eRate Confirmation',broker);
  const link={...msg('link','eRate Confirmation',broker),hasAttachments:false};
  assert.equal((await resolve([a,link])).thread.messageId,'pdf');
  const other={...link,ccRecipients:[address('unknown@intxlog.com')]};
  assert.equal((await resolve([a,other])).reason,'ambiguous_thread');
  assert.equal((await resolve([a,{...link,hasAttachments:true}])).reason,'ambiguous_thread');
});
