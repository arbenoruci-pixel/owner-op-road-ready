import assert from 'node:assert/strict';
import test from 'node:test';
import {sendPilotCode,project,portal} from '../../supabase/functions/_shared/operator-outlook.js';

const identity='pilot@example.invalid';
const office='nartaexpress@hotmail.com';
const key='re_synthetic_sender_key_123456789';

function setup({granted=true,domainReady=true,sentStatus=200,wrongMailbox=false,drop=false}={}){
 const requests=[];
 const deps={
   getEnv:name=>({SUPABASE_SERVICE_ROLE_KEY:'fixture',SUPABASE_URL:project})[name],
   request:async(url,init)=>{
     requests.push({url,init});
     if(url.endsWith('rr_operator_mail_token'))return Response.json(granted?{
       refresh:'fixture-refresh',subject:'self',sender:office,revision:'a'}:null);
     if(url.endsWith('rr_company_resend_invoice_grant'))
       return Response.json(domainReady?{enabled:true,sender:'docs@nartaexpress.com',key}:null);
     if(url.includes('/admin/generate_link'))
       return Response.json({
         email:wrongMailbox?'other@example.invalid':identity,
         email_otp:'123456',
         hashed_token:'x'.repeat(64)
       });
     assert.equal(url,'https://api.resend.com/emails');
     assert.equal(init.headers.Authorization,'Bearer '+key);
     assert.equal(init.headers['Idempotency-Key'],'rr-login-'+'x'.repeat(48));
     const m=JSON.parse(init.body);
     assert.equal(m.from,'Narta Express LLC <docs@nartaexpress.com>');
     assert.deepEqual(m.to,[identity]);
     assert.equal(m.cc,undefined,'Sign-in credentials must never be copied to office');
     assert.equal(m.bcc,undefined);
     assert.equal(m.reply_to,office);
     assert.match(m.text,/123456/);
     assert.match(m.text,/\/operator\/confirm#token_hash=x{64}/);
     if(drop)throw Error('Lost provider response');
     return sentStatus===200?Response.json({id:crypto.randomUUID()}):new Response(null,{status:sentStatus});
   }
 };
 return {email:identity,deps,requests};
}
test('no active sign-in grant preserves original auth delivery path',async()=>{
 const {email,deps,requests}=setup({granted:false});
 assert.equal(await sendPilotCode(email,deps),false);
 assert.deepEqual(requests.map(r=>r.url.split('/').at(-1)),['rr_operator_mail_token']);
});
test('sender configuration is checked without leaking any sign-in code',async()=>{
 const {email,deps,requests}=setup({domainReady:false});
 await assert.rejects(sendPilotCode(email,deps),/domain_sender_unavailable/);
 assert.ok(!requests.some(r=>r.url.includes('/admin/generate_link')));
});
test('authenticated pilot receives one code from Narta domain and no office CC',async()=>{
 const {email,deps,requests}=setup();
 assert.equal(await sendPilotCode(email,deps),true);
 assert.equal(requests.filter(r=>r.url==='https://api.resend.com/emails').length,1);
 assert.ok(requests.some(r=>r.url.endsWith('rr_company_resend_invoice_grant')));
 assert.ok(!requests.some(r=>r.url.includes('graph.microsoft.com')));
});
test('a mismatched generated identity cannot receive the sign-in link',async()=>{
 const {email,deps,requests}=setup({wrongMailbox:true});
 await assert.rejects(sendPilotCode(email,deps),/code_generation/);
 assert.equal(requests.filter(r=>r.url==='https://api.resend.com/emails').length,0);
});
test('provider rejections and ambiguous responses never create another code',async()=>{
 for(const opts of [{sentStatus:429},{sentStatus:403}]){
   const {email,deps,requests}=setup(opts);
   await assert.rejects(sendPilotCode(email,deps),/mail_delivery/);
   assert.equal(requests.filter(r=>r.url.includes('/admin/generate_link')).length,1);
 }
 const {email,deps,requests}=setup({drop:true});
 await assert.rejects(sendPilotCode(email,deps),/delivery_unknown/);
 assert.equal(requests.filter(r=>r.url==='https://api.resend.com/emails').length,1);
});
