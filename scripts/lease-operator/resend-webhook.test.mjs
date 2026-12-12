import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import fs from 'node:fs';
import {handleResendWebhook,verifyResendEvent} from '../../supabase/functions/rr-resend-webhook/worker.js';
const crypto=globalThis.crypto||webcrypto;
const key=new Uint8Array(32).fill(37),secret='whsec_'+Buffer.from(key).toString('base64');
const now=Math.floor(Date.now()/1000);
const project='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const event={type:'email.delivered',data:{email_id:'a-mail-id-001',to:['broker@example.invalid']}};
async function signed(payload=event,{timestamp=now,signatureOverride}={}){
  const raw=JSON.stringify(payload),id='evt_synthetic_0000000001';
  const hkey=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=Buffer.from(await crypto.subtle.sign('HMAC',hkey,new TextEncoder().encode(id+'.'+timestamp+'.'+raw))).toString('base64');
  const headers=new Headers({'svix-id':id,'svix-timestamp':String(timestamp),'svix-signature':signatureOverride||'v1,'+signature});
  return {raw,headers,request:()=>new Request(project+'/functions/v1/rr-resend-webhook',{method:'POST',headers,body:raw})};
}
const getEnv=name=>({SUPABASE_URL:project,SUPABASE_SERVICE_ROLE_KEY:'synthetic-service-key',RESEND_WEBHOOK_SECRET:secret})[name];
test('signed webhook yields broker-received event and never makes a new outbound message',async()=>{
  const msg=await signed(),calls=[];
  assert.equal(await verifyResendEvent(msg.raw,msg.headers,secret,{now:now*1000}),true);
  const response=await handleResendWebhook(msg.request(),{getEnv,async request(url,init){
    calls.push({url,payload:JSON.parse(init.body)});
    return {ok:true};
  }});
  assert.equal(response.status,204);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/\/rpc\/rr_resend_ingest_broker_event$/);
  assert.equal(calls[0].payload.p_type,'email.delivered');
  assert.equal(calls[0].payload.p_recipient,'broker@example.invalid');
  assert.equal(calls[0].payload.p_provider_message_id,'a-mail-id-001');
});
test('unsigned, forged, expired and malformed hooks are rejected without backend writes',async()=>{
  let calls=0;
  const deps={getEnv,request:async()=>{calls++;return {ok:true}}};
  for(const patch of [
    {signatureOverride:'v1,'+Buffer.alloc(32,1).toString('base64')},
    {timestamp:now-700},
  ]){
    const msg=await signed(event,patch);
    assert.equal((await handleResendWebhook(msg.request(),deps)).status,400);
  }
  const ordinary=new Request(project+'/functions/v1/rr-resend-webhook',{method:'POST',body:JSON.stringify(event)});
  assert.equal((await handleResendWebhook(ordinary,deps)).status,400);
  assert.equal(calls,0);
});
test('Hotmail CC bounce remains scoped to Hotmail recipient; broker status unchanged by SQL predicate',async()=>{
  const payload={type:'email.bounced',data:{email_id:'a-mail-id-001',to:['nartaexpress@hotmail.com'],bounce:{message:'mailbox rejected'}}};
  const msg=await signed(payload),rows=[];
  await handleResendWebhook(msg.request(),{getEnv,request:async(url,init)=>{rows.push(JSON.parse(init.body));return {ok:true}}});
  assert.equal(rows[0].p_recipient,'nartaexpress@hotmail.com');
  const migration=fs.readFileSync(new URL('../../supabase/migrations/20261212073000_resend_broker_receipts.sql',import.meta.url),'utf8');
  assert.match(migration,/lower\(r\.recipient\)=lower\(p_recipient\)/);
  assert.match(migration,/unique\(kind,job_id,part\)/);
  assert.match(migration,/enable row level security/);
  assert.match(migration,/revoke all on function public\.rr_resend_ingest_broker_event/);
});
