// All provider/database calls in this test are synthetic. Never send real mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {handlePacketSend} from '../../supabase/functions/rr-company-packet-send/worker.js';
import {invoiceResendPayload,submitFactoringInvoice} from '../../supabase/functions/_shared/resend-invoice.js';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
const config={enabled:true,sender:'docs@nartaexpress.com',key:'re_synthetic_for_tests_only'};
async function invoice(){
 const number='NEX-1234',date='2026-12-12',amount=250000;
 const pdf=await PDFDocument.create();
 for(let i=0;i<3;i++)pdf.addPage();
 pdf.setTitle('Narta Express LLC | Invoice '+number+' | Load 1234');
 pdf.setAuthor('Narta Express LLC');
 pdf.setSubject('Invoice '+number+' | '+date+' | USD cents '+amount);
 const bytes=Buffer.from(await pdf.save());
 const sources=[{id:id(2),sha256:'a'.repeat(64),revision:0},{id:id(3),sha256:'b'.repeat(64),revision:0}];
 return {loadId:id(1),number,date,approved:true,revision:0,
   freightCents:amount,grossCents:amount,totalCents:amount,
   sources,receipts:[],pdf:bytes.toString('base64'),sha256:hash(bytes)};
}
const requestBody=(v)=>new Request(project+'/functions/v1/rr-company-packet-send',{method:'POST',
 headers:{origin:portal,Authorization:'Bearer fake-owner','Content-Type':'application/json'},body:JSON.stringify(v)});
function harness(opts={}){
 const calls=[],messages=[],claims=[],records=[],finished=[];
 const deps={
   getEnv:key=>key==='SUPABASE_URL'?project:'stub',
   async request(url,init={}){
     calls.push(url);
     if(url===project+'/auth/v1/user')return Response.json({id:opts.actor||owner});
     if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_grant')
       return Response.json(opts.config===undefined?config:opts.config);
     if(url===project+'/rest/v1/rpc/rr_company_packet_claim'){
       claims.push(JSON.parse(init.body));
       return Response.json(opts.claim||{status:'claimed',claim_id:id(7),invoice_number:'NEX-1234',load_number:'1234'});
     }
     if(url===project+'/rest/v1/rpc/rr_company_packet_store')return Response.json(true);
     if(url===project+'/rest/v1/rpc/rr_company_packet_begin_dispatch'){
       assert.equal(JSON.parse(init.body).p_claim_id,id(7));
       return Response.json('started');
     }
     if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_record'){
       records.push(JSON.parse(init.body));
       if(opts.lostReceiptResponse&&records.length===1)throw Error('response lost after receipt saved');
       return Response.json(opts.storeReceipt!==false);
     }
     if(url===project+'/rest/v1/rpc/rr_company_packet_finish'){
       finished.push(JSON.parse(init.body).p_status);return Response.json(true);
     }
     if(url==='https://api.resend.com/emails'){
       messages.push({headers:init.headers,payload:JSON.parse(init.body)});
       if(opts.disconnect)throw Error('disconnected');
       if(opts.providerStatus)return Response.json({name:'synthetic failure'},{status:opts.providerStatus});
       return Response.json({id:id(8)});
     }
     throw Error('Unexpected network request: '+url);
   },
 };
 return {deps,calls,messages,claims,records,finished};
}
test('exact FirstLine invoice via Resend, Narta Hotmail in CC/Reply-To, durable receipt before accepted',async()=>{
 const h=harness(),v=await invoice();
 const res=await handlePacketSend(requestBody(v),h.deps);
 const body=await res.json();
 assert.equal(body.status,'accepted');assert.equal(body.provider,'resend');assert.equal(body.deliveryStatus,'submitted');
 assert.deepEqual(h.finished,['accepted']);assert.equal(h.claims.length,1);
 assert.equal(h.messages.length,1);assert.equal(h.records.length,1);
 const sent=h.messages[0];
 assert.deepEqual(sent.payload.to,['ffg@firstlinefundinggroup.com']);
 assert.deepEqual(sent.payload.cc,['nartaexpress@hotmail.com']);
 assert.equal(sent.payload.reply_to,'nartaexpress@hotmail.com');
 assert.equal(sent.payload.from,'Narta Express LLC <docs@nartaexpress.com>');
 assert.equal(sent.payload.attachments[0].content,v.pdf);
 assert.equal(sent.headers['Idempotency-Key'],'narta-invoice:'+id(7));
 assert.deepEqual(h.records[0],{p_load_id:v.loadId,p_claim_id:id(7),p_provider_message_id:id(8)});
 assert.equal(h.calls.filter(x=>x.includes('graph.microsoft.com')).length,0);
 assert.equal(JSON.stringify(body).includes('re_synthetic'),false);
});
test('disabled/unapproved configuration prevents any invoice claim or send',async()=>{
 const h=harness({config:null}),v=await invoice();
 const res=await handlePacketSend(requestBody(v),h.deps);
 assert.equal((await res.json()).status,'retry');assert.equal(h.claims.length,0);assert.equal(h.messages.length,0);
});
test('a lost receipt-upsert response is recovered without replaying the accepted email',async()=>{
 const h=harness({lostReceiptResponse:true}),v=await invoice();
 const response=await handlePacketSend(requestBody(v),h.deps);
 assert.equal((await response.json()).status,'accepted');
 assert.equal(h.messages.length,1);assert.equal(h.claims.length,1);
 assert.equal(h.records.length,2);assert.deepEqual(h.records[0],h.records[1]);
 assert.deepEqual(h.finished,['accepted']);
});
test('previous submission lock prevents duplicate invoice',async()=>{
 const h=harness({claim:{status:'accepted'}}),v=await invoice();
 const response=await handlePacketSend(requestBody(v),h.deps);
 assert.equal((await response.json()).status,'invoiced');
 assert.equal(h.messages.length,0);assert.equal(h.records.length,0);
});
test('failed provider handoff is held for review rather than blind retry',async()=>{
 for(const opts of [{disconnect:true},{providerStatus:429},{providerStatus:403},{storeReceipt:false}]){
   const h=harness(opts),v=await invoice();
   const res=await handlePacketSend(requestBody(v),h.deps);
   assert.equal((await res.json()).status,'review');
   assert.deepEqual(h.finished,['review']);
   assert.equal(h.messages.length,opts.disconnect?2:1);
 }
});
test('unauthorized actor cannot obtain invoice grant or send from company identity',async()=>{
 const h=harness({actor:id(5)}),v=await invoice();
 const res=await handlePacketSend(requestBody(v),h.deps);
 assert.equal((await res.json()).status,'denied');
 assert.equal(h.calls.length,1);
});
test('sender, recipient and invoice attachment immutable by transport',async()=>{
 const payload=invoiceResendPayload({
   subject:'Narta Express LLC | Invoice NEX-1234 | Load 1234',
   body:{contentType:'Text',content:'Hello FirstLine'},
   toRecipients:[{emailAddress:{address:'ffg@firstlinefundinggroup.com'}}],
   attachments:[{name:'NEX-1234.pdf',contentType:'application/pdf',contentBytes:'JVBERi0='}],
 },config,'NEX-1234');
 assert.equal(payload.cc[0],'nartaexpress@hotmail.com');
 assert.throws(()=>invoiceResendPayload({...payload,toRecipients:[{emailAddress:{address:'evil@example.com'}}]},config,'NEX-1234'));
 await assert.rejects(()=>submitFactoringInvoice({},config,'NEX-1234','not-uuid',async()=>({status:200})));
});


// Original invoice recovery: the provider is mocked; no real network traffic.
test('saved invoice recovery retains original bytes, includes corrected RateCon, and reserves once',async()=>{
  const v=await invoice(),rate=Buffer.from(v.pdf,'base64'),rateHash=hash(rate);
  const body={mode:'resend_saved',approved:true,loadId:v.loadId,documentId:id(4),revision:1,sha256:v.sha256,
    rate:{id:id(2),revision:1,sha256:rateHash}};
  const messages=[],finishes=[],claims=[];
  const deps={getEnv:key=>key==='SUPABASE_URL'?project:'stub',async request(url,init){
    if(url===project+'/auth/v1/user')return Response.json({id:owner});
    if(url.endsWith('/rr_company_resend_invoice_grant'))return Response.json(config);
    if(url.endsWith('/rr_company_saved_domain_resend_claim')){
      claims.push(JSON.parse(init.body));
      return Response.json(claims.length>1?{status:'submitted'}:{status:'claimed',claimId:id(7),number:v.number,amountCents:v.totalCents,
        pdf:v.pdf,sha256:v.sha256,rate:{pdf:rate.toString('base64'),sha256:rateHash}});
    }
    if(url==='https://api.resend.com/emails'){messages.push({headers:init.headers,payload:JSON.parse(init.body)});return Response.json({id:id(8)});}
    if(url.endsWith('/rr_company_saved_domain_resend_finish')){finishes.push(JSON.parse(init.body));return Response.json(true);}
    throw Error('Unexpected request');
  }};
  assert.equal((await (await handlePacketSend(requestBody(body),deps)).json()).status,'submitted');
  assert.equal((await (await handlePacketSend(requestBody(body),deps)).json()).status,'submitted');
  assert.equal(messages.length,1);
  assert.deepEqual(messages[0].payload.to,['ffg@firstlinefundinggroup.com']);
  assert.deepEqual(messages[0].payload.cc,['nartaexpress@hotmail.com']);
  assert.equal(messages[0].payload.from,'Narta Express LLC <docs@nartaexpress.com>');
  assert.equal(messages[0].payload.attachments[0].content,v.pdf);
  assert.equal(messages[0].payload.attachments[1].filename,v.number+'-Updated-RateCon.pdf');
  assert.equal(messages[0].headers['Idempotency-Key'],'narta-invoice-resend:'+id(7));
  assert.deepEqual(finishes,[{p_load_id:v.loadId,p_claim_id:id(7),p_status:'submitted',p_provider_message_id:id(8)}]);
});
test('saved recovery cannot override recipient, attach unverified bytes, or retry an uncertain send',async()=>{
  const v=await invoice(),body={mode:'resend_saved',approved:true,loadId:v.loadId,documentId:id(4),revision:1,sha256:v.sha256,rate:null};
  for(const scenario of ['tamper','denied','wrong_hash','disconnect','review']){
    let claimed=0,sent=0,finished=[];
    const deps={getEnv:key=>key==='SUPABASE_URL'?project:'stub',async request(url,init){
      if(url===project+'/auth/v1/user')return Response.json({id:scenario==='denied'?id(5):owner});
      if(url.endsWith('/rr_company_resend_invoice_grant'))return Response.json(config);
      if(url.endsWith('/rr_company_saved_domain_resend_claim')){
        claimed++;
        return Response.json(scenario==='review'||claimed>1?{status:'review'}:{status:'claimed',claimId:id(7),number:v.number,
          amountCents:v.totalCents,pdf:scenario==='wrong_hash'?'JVBERi0xLjQKJSVFT0Y=':v.pdf,sha256:v.sha256,rate:null});
      }
      if(url==='https://api.resend.com/emails'){sent++;throw Error('response lost');}
      if(url.endsWith('/rr_company_saved_domain_resend_finish')){finished.push(JSON.parse(init.body).p_status);return Response.json(true);}
      throw Error('Unexpected request');
    }};
    const input=scenario==='tamper'?{...body,recipient:'evil@example.test'}:body;
    const res=await handlePacketSend(requestBody(input),deps);
    assert.equal((await res.json()).status,scenario==='tamper'?'invalid':scenario==='denied'?'denied':'review');
    if(scenario==='disconnect'){await handlePacketSend(requestBody(body),deps);assert.deepEqual(finished,['review']);}
    assert.equal(sent,scenario==='disconnect'?2:0);
    if(['tamper','denied'].includes(scenario))assert.equal(claimed,0);
  }
});
