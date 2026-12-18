// Synthetic transports and clients only. Never sends real mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {submitFactoringInvoice} from '../../supabase/functions/_shared/resend-invoice.js';
import {packetStatus} from '../../app/operator/invoiceWizard.js';
const claim='00000000-0000-4000-8000-000000000001';
const provider='00000000-0000-4000-8000-000000000002';
const config={enabled:true,sender:'docs@nartaexpress.com',key:'re_synthetic_for_tests_only'};
const message={subject:'Narta Express LLC | Invoice NEX-1234 | Load 1234',
  body:{contentType:'Text',content:'Invoice NEX-1234'},
  toRecipients:[{emailAddress:{address:'ffg@firstlinefundinggroup.com'}}],
  attachments:[{name:'NEX-1234.pdf',contentType:'application/pdf',contentBytes:'JVBERi0='}]};

test('lost provider response is recovered with identical body and idempotency key',async()=>{
  const requests=[];let accepted=0;
  const receipt=await submitFactoringInvoice(message,config,'NEX-1234',claim,async(url,init)=>{
    requests.push({url,body:init.body,key:init.headers['Idempotency-Key']});
    if(requests.length===1){accepted++;throw Error('response lost after acceptance');}
    // Provider returns the original result for the replay, without a second send.
    return Response.json({id:provider});
  });
  assert.equal(receipt.messageId,provider);
  assert.equal(accepted,1);assert.equal(requests.length,2);
  assert.deepEqual(requests[1],requests[0]);
});

test('server error/invalid success recovers once; repeated uncertainty stays held',async()=>{
  for(const first of ['503','invalid','json','lost']){
    let count=0;
    const receipt=await submitFactoringInvoice(message,config,'NEX-1234',claim,async()=>{
      if(++count>1)return Response.json({id:provider});
      if(first==='503')return new Response(null,{status:503});
      if(first==='invalid')return Response.json({id:'invalid'});
      if(first==='json')return new Response('{');
      throw Error('lost');
    });
    assert.equal(receipt.messageId,provider);assert.equal(count,2);
  }
  let count=0;
  await assert.rejects(()=>submitFactoringInvoice(message,config,'NEX-1234',claim,async()=>{
    count++;throw Error('lost');
  }),/uncertain_submission/);
  assert.equal(count,2);
});

test('throttle/auth/conflict/validation and Retry-After never trigger immediate replay',async()=>{
  for(const status of [400,401,403,409,422,429,503]){
    let count=0;
    await assert.rejects(()=>submitFactoringInvoice(message,config,'NEX-1234',claim,async()=>{
      count++;return new Response(null,{status,headers:status===503?{'Retry-After':'30'}:{}});
    }),/provider_rejected/);
    assert.equal(count,1);
  }
});

test('bounded recovery cannot replay after delayed process suspension',async()=>{
  const now=Date.now;let elapsed=0,count=0;
  Date.now=()=>elapsed;
  try{
    await assert.rejects(()=>submitFactoringInvoice(message,config,'NEX-1234',claim,async()=>{
      count++;elapsed=25*3600000;throw Error('lost');
    }),/uncertain_submission/);
    assert.equal(count,1);
  }finally{Date.now=now;}
});

test('existing status refresh recovers exact stored receipt without mail or a retry release',async()=>{
  for(const status of ['sending','review']){
    const calls=[];
    const client={rpc:async(name,args)=>{
      calls.push({name,args});
      return {data:{status:name==='rr_company_packet_status'?status:'accepted',owner:true},error:null};
    }};
    assert.equal((await packetStatus(client,claim)).status,'accepted');
    assert.deepEqual(calls.map(c=>c.name),['rr_company_packet_status','rr_company_packet_verify_submission']);
    assert.ok(calls.every(c=>c.args.p_load_id===claim));
  }
});

test('absent/unavailable receipt keeps hold, and never verifies another user or accepted invoice',async()=>{
  for(const response of [{data:{status:'review'}},{error:{message:'unavailable'}},null]){
    let count=0;
    const client={rpc:async()=>{
      if(++count===1)return {data:{status:'review',owner:true}};
      if(response===null)throw Error('network');return response;
    }};
    assert.equal((await packetStatus(client,claim)).status,'review');
  }
  for(const first of [{status:'review',owner:false},{status:'accepted',owner:true},{status:'retry',owner:true}]){
    let count=0;
    assert.deepEqual(await packetStatus({rpc:async()=>{count++;return {data:first};}},claim),first);
    assert.equal(count,1);
  }
});
