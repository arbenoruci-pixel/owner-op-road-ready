import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {handleDriverRate} from '../../supabase/functions/rr-driver-rate-mail/worker.js';
import {nartaFrom,nartaOffice,submitNartaMail} from '../../supabase/functions/_shared/domain-mail.js';
import {project} from '../../supabase/functions/_shared/operator-outlook.js';

const input={job:randomUUID(),ticket:'a'.repeat(64)};
const sender={enabled:true,sender:nartaFrom,key:'re_test_fixture_only'};
const receipt=randomUUID();
const driver='driver@example.test';
const original=Buffer.from('%PDF-1.7\n% MyLoad fixture\n%%EOF');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function request(payload=input){
  const body=JSON.stringify(payload);
  return new Request('https://example.test/',{method:'POST',body,headers:{'content-length':String(Buffer.byteLength(body))}});
}

// Only the injected request function runs. Every RPC and provider call is local.
function fixture({fields={},allow=true,send=true,provider=()=>Response.json({id:receipt})}={}){
  const job={recipient:driver,number:'123/45',revision:2,load:randomUUID(),document:randomUUID(),
    backend:'database',mime:'application/pdf',size:original.length,sha256:sha(original),bytes:original.toString('base64'),...fields};
  const steps=[],emails=[],calls=[];
  let available=allow;
  const deps={
    getEnv:name=>({SUPABASE_URL:project,SUPABASE_SERVICE_ROLE_KEY:'test-only'})[name],
    async request(url,init){
      calls.push(url);
      const args=JSON.parse(init.body);
      if(url===project+'/rest/v1/rpc/rr_driver_rate_mail_step'){
        steps.push(args);
        if(args.p_action==='claim'){
          if(!available||args.p_ticket!==input.ticket||args.p_id!==input.job)return Response.json(null);
          available=false;
          return Response.json(job);
        }
        return Response.json(args.p_action!=='send'||send);
      }
      if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_grant')return Response.json(sender);
      if(url==='https://api.resend.com/emails'){
        emails.push({body:args,headers:init.headers});
        return provider();
      }
      throw Error('Unexpected request');
    },
  };
  return {calls,steps,emails,actions:()=>steps.map(s=>s.p_action),run:payload=>handleDriverRate(request(payload),deps)};
}

test('one verified PDF goes only to the assigned driver, with a stable key and a provider receipt',async()=>{
  const f=fixture();
  assert.equal((await f.run()).status,204);
  assert.deepEqual(f.actions(),['claim','send','accepted']);
  assert.ok(f.steps.every(s=>s.p_id===input.job&&s.p_ticket===input.ticket));
  assert.equal(f.steps.at(-1).p_receipt,receipt);
  assert.equal(f.emails.length,1);
  const {body,headers}=f.emails[0];
  assert.equal(headers['Idempotency-Key'],'rr-driver-rate-'+input.job);
  assert.deepEqual(body.to,[driver]);
  assert.equal(body.cc,undefined);
  assert.equal(body.bcc,undefined);
  assert.equal(body.reply_to,nartaOffice);
  assert.match(body.subject,/#123\/45 \(revision 2\)/);
  assert.deepEqual(body.attachments,[{filename:'Rate-Con-123_45.pdf',content:original.toString('base64')}]);
  assert.ok(!JSON.stringify(body).includes(input.ticket));
  assert.equal((await f.run()).status,403);
  assert.equal(f.emails.length,1);
});

test('reject forged recipients and malformed tickets before lookup, and denied or stale tickets before mail',async()=>{
  const f=fixture({allow:false});
  assert.equal((await f.run({...input,recipient:'unexpected@example.test'})).status,400);
  assert.equal((await f.run({...input,ticket:'short'})).status,400);
  assert.equal(f.calls.length,0);
  assert.equal((await f.run()).status,403);
  assert.deepEqual(f.actions(),['claim']);
  assert.equal(f.calls.length,1);
  assert.equal(f.emails.length,0);
});

test('stop if the driver or current document changes between claim and submission',async()=>{
  const f=fixture({send:false});
  assert.equal((await f.run()).status,409);
  assert.deepEqual(f.actions(),['claim','send']);
  assert.equal(f.emails.length,0);
});

test('a corrupt, mismatched, invalid or oversized original never reaches send authorization',async()=>{
  const bad=Buffer.from('Not a PDF');
  for(const fields of [{sha256:'0'.repeat(64)},{size:original.length+1},{mime:'image/jpeg'},
    {bytes:bad.toString('base64'),size:bad.length,sha256:sha(bad)},{size:12*1024*1024+1}]){
    const f=fixture({fields});
    assert.equal((await f.run()).status,502);
    assert.ok(!f.actions().includes('send'));
    assert.equal(f.emails.length,0);
  }
});

test('unsafe or office addresses cannot substitute for the driver',async()=>{
  for(const recipient of [nartaOffice,nartaFrom,'driver@example.test,other@example.test']){
    const f=fixture({fields:{recipient}});
    assert.equal((await f.run()).status,502);
    assert.equal(f.emails.length,0);
    assert.ok(!f.actions().includes('accepted'));
  }
});

test('retry throttling, hold permanent and uncertain submissions for review',async()=>{
  for(const [provider,outcome] of [
    [()=>new Response(null,{status:429}),'retry'],
    [()=>new Response(null,{status:403}),'review'],
    [()=>{throw Error('transport timeout');},'review'],
    [()=>Response.json({id:'malformed'}),'review'],
  ]){
    const f=fixture({provider});
    assert.equal((await f.run()).status,502);
    assert.deepEqual(f.actions(),['claim','send',outcome]);
    assert.equal(f.emails.length,1);
  }
});

test('ordinary non-driver mail still includes the office copy',async()=>{
  let envelope;
  const result=await submitNartaMail({
    toRecipients:[{emailAddress:{address:'dispatch@example.test'}}],
    subject:'Routine load notice',body:{contentType:'Text',content:'Fixture'},
  },sender,async(url,init)=>{envelope=JSON.parse(init.body);return Response.json({id:receipt});},'fixture-mail-1');
  assert.equal(result.status,202);
  assert.deepEqual(envelope.to,['dispatch@example.test']);
  assert.deepEqual(envelope.cc,[nartaOffice]);
});
