import assert from 'node:assert/strict';
import test from 'node:test';
import {handleInvite} from '../../supabase/functions/rr-company-invite-mail/worker.js';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {domainGrant} from './narta-test-adapter.mjs';

const owner='10000000-0000-4000-8000-000000000001',invite='10000000-0000-4000-8000-000000000007';
const email='manager@example.invalid',sender='nartaexpress@hotmail.com';
const hash='a'.repeat(48);
async function send(options={}) {
  const calls=[];
  const env={SUPABASE_URL:project,SUPABASE_ANON_KEY:'anon-test',SUPABASE_SERVICE_ROLE_KEY:'service-test',RR_OPERATOR_MAIL_CLIENT_SECRET:'mail-test'};
  const req=new Request('https://unit.invalid/rr-company-invite-mail',{method:'POST',headers:{Authorization:'Bearer caller','Content-Type':'application/json'},body:JSON.stringify({ownerId:owner,email})});
  const res=await handleInvite(req,{getEnv:k=>env[k],request:async (raw,init)=>{
    const url=new URL(raw),path=url.pathname.split('/').pop();
    calls.push(path);
    if(path==='rr_company_invite_admin'){
      assert.equal(init.headers.Authorization,'Bearer caller'); assert.equal(init.headers.apikey,'anon-test');
      assert.deepEqual(JSON.parse(init.body),{p_owner:owner,p_email:email});
      return options.denied?new Response(null,{status:403}):Response.json(invite);
    }
    if(path==='rr_lease_reserve_login_request')return Response.json(!options.throttled);
    if(path==='users') {
      assert.deepEqual(JSON.parse(init.body),{email,email_confirm:false});
      return options.existing?Response.json({code:'email_exists'},{status:422}):Response.json({});
    }
    if(path==='rr_company_admin_invite_mail_grant') {
      assert.deepEqual(JSON.parse(init.body),{p_owner:owner,p_email:email,p_invite:invite});
      return Response.json(options.noSender?null:{sender,subject:'mailbox',revision:'1',refresh:'refresh'});
    }
    if(path==='rr_company_resend_invoice_grant'){
      return Response.json({...domainGrant,...(options.wrongSender?{sender:'invalid@example.invalid'}:{})});
    }
    if(path==='generate_link')return Response.json({email,email_otp:'123456',hashed_token:hash});
    if(path==='emails'){
      const body=JSON.parse(init.body);
      assert.deepEqual(body.to,[email]);
      assert.equal(body.from,'Narta Express LLC <docs@nartaexpress.com>');
      assert.equal(body.reply_to,'nartaexpress@hotmail.com');
      assert.ok(body.text.includes(portal+'/operator/confirm?companyInvite='+invite+'#token_hash='+hash));
      return new Response(JSON.stringify({id:crypto.randomUUID()}),
        {status:options.deliveryError?503:200,headers:{'Content-Type':'application/json'}});
    }
    if(path==='otp'){
      assert.equal(url.searchParams.get('redirect_to'),portal+'/operator/carrier?invite='+invite);
      assert.deepEqual(JSON.parse(init.body),{email,create_user:false});
      return Response.json({});
    }
    throw Error('unexpected '+path);
  }});
  return {res,calls};
}
test('only an authorized invitation is provisioned and mailed to a new or existing account',async()=>{
  for(const existing of [false,true]){
    const {res,calls}=await send({existing});
    assert.equal(res.status,200);
    assert.deepEqual(await res.json(),{ok:true});
    assert.equal(calls.filter(n=>n==='emails').length,1);
  }
});
test('rejects unauthorized and rapid repeat requests before provisioning or delivery',async()=>{
  const denied=await send({denied:true});
  assert.equal(denied.res.status,403);assert.deepEqual(denied.calls,['rr_company_invite_admin']);
  const throttle=await send({throttled:true});
  assert.equal(throttle.res.status,429);assert.equal(throttle.calls.includes('users'),false);
});
test('a different Outlook mailbox or uncertain mail failure never reports delivery or sends twice',async()=>{
  for(const options of [{wrongSender:true},{deliveryError:true}]){
    const {res,calls}=await send(options);assert.equal(res.status,503);
    assert.equal(calls.includes('otp'),false);
    assert.equal(calls.filter(n=>n==='emails').length,options.deliveryError?1:0);
  }
});
test('a tenant without an Outlook grant can use the configured Supabase Auth sender',async()=>{
  const {res,calls}=await send({noSender:true});
  assert.equal(res.status,200);assert.equal(calls.at(-1),'otp');
});

test('office API verifies the session and passes only the normalized email and company to the invite worker',async()=>{
  const {operatorHandler}=await import('../../lib/rr-lease/operator-api.js');
  const calls=[];
  const handler=operatorHandler('inviteAdmin',{url:project,key:'anon-test',clientFactory:(_url,_key,config)=>{
    assert.equal(config.global.headers.Authorization,'Bearer caller');
    return {
      auth:{getUser:async token=>{assert.equal(token,'caller');return {data:{user:{id:owner,email_confirmed_at:'2026-01-01'}}};}},
      functions:{invoke:async(name,payload)=>{calls.push([name,payload]);return {data:{ok:true}};}},
    };
  }});
  const req=new Request('https://unit.invalid/api/operator/team/invite',{
    method:'POST',headers:{Authorization:'Bearer caller','Content-Type':'application/json'},
    body:JSON.stringify({ownerId:owner,email:'  '+email.toUpperCase()+' '}),
  });
  const response=await handler(req);
  assert.equal(response.status,200);
  assert.deepEqual(calls,[['rr-company-invite-mail',{body:{ownerId:owner,email}}]]);
});
