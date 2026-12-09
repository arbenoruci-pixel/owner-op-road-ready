// Synthetic HTTP fixtures only. No real account, invitation, email or credential
// is created; every worker dependency and API transport is replaced below.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,webcrypto} from 'node:crypto';
import {handleCompanyActivation} from '../../supabase/functions/rr-company-activation/worker.js';
import {companyActivationHandler} from '../../lib/rr-lease/company-activation-api.js';
import {operatorHandler} from '../../lib/rr-lease/operator-api.js';

const project='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const portal='https://owner-op-road-ready.vercel.app';
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(1),recipient=id(2),invite=id(3),reservation=id(4),nonce=id(5),attempt=id(6),sessionId=id(7),other=id(8);
const email='new-manager@example.invalid',ownerEmail='fixture-owner@example.invalid';
const code='123456789ABC',formattedCode='1234-5678-9ABC',password='Fixture password 47!';
const proof='a'.repeat(64),refresh='fixture-recipient-refresh';
const env={SUPABASE_URL:project,SUPABASE_ANON_KEY:'fixture-anon',SUPABASE_SERVICE_ROLE_KEY:'fixture-service'};
const grant={id:invite,originInviteId:invite,reservationId:reservation,ownerId:owner,nonce,email,userId:recipient};
const activationUrl=portal+'/operator?company=1&invite='+invite+'&activate=1';
const jwt=overrides=>Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+
  Buffer.from(JSON.stringify({sub:recipient,session_id:sessionId,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,...overrides})).toString('base64url')+'.fixture-signature';
const access=jwt();
const recipientUser={id:recipient,email,email_confirmed_at:'2026-12-09T00:00:00Z',is_anonymous:false};
const session={access_token:access,refresh_token:refresh,user:recipientUser};
const redeemBody={action:'redeem',inviteId:invite,email,code:formattedCode,password};
const issueBody={action:'issue',ownerId:owner,email};
const codeHash=createHash('sha256').update(invite+':'+code).digest('hex');
const noCache=response=>{
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('pragma'),'no-cache');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
};

function fixture(options={}){
  const calls=[],unexpected=[],violations=[];
  const context={...grant,originInviteId:options.originInviteId??grant.originInviteId};
  let checks=0;
  const expiresAt=new Date(Date.now()+15*60*1000).toISOString();
  const result=(key,value,status=200)=>{
    const override=options.overrides?.[key];
    if(override?.throws)throw new Error('Synthetic transport failure: fixture-secret-value');
    return Response.json(override&&Object.hasOwn(override,'json')?override.json:value,{status:override?.status||status});
  };
  const deps={getEnv:name=>(options.env||env)[name],crypto:{subtle:webcrypto.subtle,
    randomUUID:()=>attempt,getRandomValues:bytes=>{for(let i=0;i<bytes.length;i++)bytes[i]=i+1;return bytes;}},
    request:async(raw,init={})=>{
      const url=new URL(raw),method=init.method||'GET',headers=new Headers(init.headers),body=init.body?JSON.parse(init.body):null;
      const call={path:url.pathname+url.search,method,body,auth:headers.get('authorization'),key:headers.get('apikey')};
      calls.push(call);
      try{
        assert.equal(url.origin,project,'Fixtures never leave the configured Auth project.');
        const authorized=(token,key)=>{assert.equal(call.auth,'Bearer '+token);assert.equal(call.key,key);};
        if(url.pathname==='/auth/v1/user'&&method==='GET'){
          authorized('fixture-owner','fixture-anon');
          return result('owner',{id:owner,email:ownerEmail,email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false});
        }
        if(url.pathname==='/auth/v1/user'&&method==='PUT'){
          authorized(options.expectedAccess||access,'fixture-anon');
          assert.deepEqual(body,{password});
          return result('password',recipientUser);
        }
        if(url.pathname==='/auth/v1/admin/users'){
          authorized('fixture-service','fixture-service');assert.equal(method,'POST');
          assert.deepEqual(body,{email,email_confirm:false,app_metadata:{rr_company_activation:{
            reservation_id:reservation,owner_id:owner,invite_id:context.originInviteId,nonce}}});
          return result('create',{id:recipient,email,email_confirmed_at:null});
        }
        if(url.pathname==='/auth/v1/admin/generate_link'){
          authorized('fixture-service','fixture-service');assert.equal(method,'POST');
          assert.deepEqual(body,{type:'invite',email,redirect_to:portal+'/operator?company=1&invite='+invite});
          return result('generate',{id:recipient,email,email_confirmed_at:null,verification_type:'invite',hashed_token:proof,
            email_otp:'fixture-provider-proof',action_link:'https://example.invalid/internal-proof'});
        }
        if(url.pathname==='/auth/v1/verify'){
          authorized('fixture-anon','fixture-anon');assert.equal(method,'POST');
          assert.deepEqual(body,{type:'invite',token_hash:proof});
          return result('verify',session);
        }
        if(url.pathname==='/auth/v1/logout'){
          authorized(options.expectedAccess||access,'fixture-anon');assert.equal(method,'POST');
          assert.equal(url.searchParams.get('scope'),'local');
          return new Response(null,{status:204});
        }
        const name=url.pathname.replace('/rest/v1/rpc/','');
        assert.equal(method,'POST');
        if(name==='rr_company_activation_reserve'){
          authorized('fixture-owner','fixture-anon');assert.deepEqual(body,{p_owner:owner,p_email:email});
          return result('reserve',{...context,userId:options.existing?recipient:null});
        }
        if(name==='rr_company_activation_bind'){
          authorized('fixture-service','fixture-service');assert.deepEqual(body,{p_reservation:reservation,p_user:recipient});
          return result('bind',context);
        }
        if(name==='rr_company_activation_issue'){
          authorized('fixture-owner','fixture-anon');assert.deepEqual(body,{p_reservation:reservation,p_hash:codeHash});
          return result('issue',{...context,expiresAt});
        }
        if(name==='rr_company_activation_claim'){
          authorized('fixture-service','fixture-service');
          assert.deepEqual(body,{p_invite:invite,p_email:email,p_hash:codeHash,p_attempt:attempt});
          return result('claim',{...context,ok:true,attemptId:attempt});
        }
        if(name==='rr_company_activation_check'){
          authorized('fixture-service','fixture-service');assert.deepEqual(body,{p_reservation:reservation,p_attempt:attempt});
          return result('check'+(++checks),{...context,ok:true});
        }
        if(name==='rr_company_activation_finalize'){
          authorized(options.expectedAccess||access,'fixture-anon');
          assert.deepEqual(body,{p_reservation:reservation,p_attempt:attempt,p_session:sessionId});
          return result('finalize',{ok:true,ownerId:owner});
        }
        if(name==='rr_company_activation_abort'){
          authorized('fixture-service','fixture-service');assert.deepEqual(body,{p_reservation:reservation,p_attempt:attempt});
          return result('abort',{ok:true});
        }
        unexpected.push(call.path);return Response.json({error:'unexpected fixture request'},{status:500});
      }catch(error){
        if(error.name==='AssertionError')violations.push(error);
        throw error;
      }
    },
  };
  return {calls,expiresAt,async run(payload=redeemBody,requestOptions={}){
    const request=new Request('https://edge.example.invalid/rr-company-activation',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer fixture-owner',Origin:portal,...requestOptions.headers},
      body:requestOptions.rawBody??JSON.stringify(payload)});
    const response=await handleCompanyActivation(request,deps);
    assert.deepEqual(unexpected,[]);assert.deepEqual(violations,[]);
    noCache(response);
    return {response,body:await response.json(),calls};
  }};
}
const names=calls=>calls.map(call=>call.path.split('/').pop());
const hasAuthProof=calls=>calls.some(call=>['/auth/v1/admin/generate_link','/auth/v1/verify'].includes(call.path));
const mutationCount=(calls,path)=>calls.filter(call=>call.path===path).length;

test('only the verified legal owner can reserve and issue; owner receives custom code and public reference only',async()=>{
  for(const existing of [false,true]){
    const f=fixture({existing}),{response,body,calls}=await f.run({...issueBody,email:'  '+email.toUpperCase()+'  '});
    assert.equal(response.status,200);
    assert.deepEqual(body,{id:invite,email,code:formattedCode,expiresAt:f.expiresAt,activationUrl});
    assert.equal(mutationCount(calls,'/auth/v1/admin/users'),existing?0:1);
    assert.equal(hasAuthProof(calls),false);
    assert.doesNotMatch(JSON.stringify(body),/fixture-service|hashed_token|email_otp|access_token|refresh_token|nonce|reservation/);
    assert.equal(calls.some(call=>/mail|\/otp/.test(call.path)),false);
  }
  for(const actor of [{id:other,email_confirmed_at:'2026-01-01'},
    {id:owner,email_confirmed_at:null},{id:owner,email_confirmed_at:'2026-01-01',is_anonymous:true}]){
    const {response,calls}=await fixture({overrides:{owner:{json:actor}}}).run(issueBody);
    assert.equal(response.status,403);assert.deepEqual(names(calls),['user']);
  }
  const denied=await fixture().run(issueBody,{headers:{Authorization:''}});
  assert.equal(denied.response.status,401);assert.equal(denied.calls.length,0);
});

test('scope/provenance denial and auth duplicates fail before a code is issued',async()=>{
  for(const overrides of [{reserve:{status:403,json:{error:'owner only'}}},
    {reserve:{json:{...grant,ownerId:other}}},{reserve:{json:{...grant,email:'other@example.invalid'}}},
    {reserve:{json:{...grant,originInviteId:'invalid'}}},
    {create:{status:422,json:{error_code:'email_exists'}}},{create:{json:{id:recipient,email,email_confirmed_at:'2026-01-01'}}},
    {create:{json:{id:recipient,email:'wrong@example.invalid',email_confirmed_at:null}}},{bind:{status:409,json:{error:'provenance mismatch'}}},
    {bind:{json:{...grant,userId:other}}},{bind:{json:{...grant,originInviteId:other}}}]){
    const {response,body,calls}=await fixture({overrides}).run(issueBody);
    assert.ok(response.status>=400);assert.ok(!Object.hasOwn(body,'code'));
    assert.equal(names(calls).includes('rr_company_activation_issue'),false);
    assert.equal(hasAuthProof(calls),false);
  }
});

test('renewed invitations keep immutable Auth provenance while code hash and shared link target the current invite',async()=>{
  const f=fixture({originInviteId:other});
  const {response,body,calls}=await f.run(issueBody);
  assert.equal(response.status,200);
  assert.equal(calls.find(call=>call.path==='/auth/v1/admin/users').body.app_metadata.rr_company_activation.invite_id,other);
  assert.equal(calls.find(call=>call.path.endsWith('/rr_company_activation_issue')).body.p_hash,codeHash);
  assert.notEqual(codeHash,createHash('sha256').update(other+':'+code).digest('hex'));
  assert.deepEqual(body,{id:invite,email,code:formattedCode,expiresAt:f.expiresAt,activationUrl});
  assert.equal(hasAuthProof(calls),false);
});

test('invalid, expired, replayed or locked claims stop before all Auth proof operations',async()=>{
  for(const reason of ['invalid','expired','used','attempts']){
    const {response,body,calls}=await fixture({overrides:{claim:{json:{ok:false,reason}}}}).run();
    assert.equal(response.status,409);assert.deepEqual(body,{error:'invalid_or_expired_code'});
    assert.deepEqual(names(calls),['rr_company_activation_claim']);assert.equal(hasAuthProof(calls),false);
  }
});

test('revocation checked before and after provider proof creation prevents verification and burns the claim',async()=>{
  for(const check of ['check1','check2']){
    const {response,calls}=await fixture({overrides:{[check]:{json:{ok:false}}}}).run();
    assert.equal(response.status,409);
    assert.equal(mutationCount(calls,'/auth/v1/verify'),0);
    assert.equal(names(calls).includes('rr_company_activation_abort'),true);
    assert.equal(mutationCount(calls,'/auth/v1/admin/generate_link'),check==='check1'?0:1);
  }
});

test('provider confirmed users, wrong identities and non-invite proofs never reach verification',async()=>{
  const generated={id:recipient,email,email_confirmed_at:null,verification_type:'invite',hashed_token:proof};
  for(const override of [{status:422,json:{error:'email_exists'}},{json:{...generated,id:other}},
    {json:{...generated,email:'wrong@example.invalid'}},{json:{...generated,email_confirmed_at:'2026-01-01'}},
    {json:{...generated,verification_type:'magiclink'}},{json:{...generated,hashed_token:'invalid'}}]){
    const {response,calls}=await fixture({overrides:{generate:override}}).run();
    assert.ok(response.status>=400);assert.equal(mutationCount(calls,'/auth/v1/verify'),0);
    assert.equal(names(calls).includes('rr_company_activation_abort'),true);
  }
});

test('successful redemption updates only recipient password, joins exact company, then returns only recipient session',async()=>{
  const {response,body,calls}=await fixture().run({...redeemBody,email:email.toUpperCase(),code:'1234 5678-9abc'});
  assert.equal(response.status,200);assert.deepEqual(body,{session:{access_token:access,refresh_token:refresh},needsPasswordSetup:false});
  assert.deepEqual(names(calls),['rr_company_activation_claim','rr_company_activation_check','generate_link',
    'rr_company_activation_check','verify','user','rr_company_activation_finalize']);
  assert.equal(names(calls).includes('rr_company_accept_admin'),false,'Membership and activation must finish in one recipient transaction.');
  assert.equal(calls.some(call=>/mail|\/otp|\/admin\/users/.test(call.path)),false);
  assert.equal(calls.find(call=>call.method==='PUT').auth,'Bearer '+access);
  assert.equal(calls.find(call=>call.method==='PUT').key,'fixture-anon');
  assert.doesNotMatch(JSON.stringify(body),/hashed_token|email_otp|fixture-service|reservation|nonce|password/);
});

test('every successful verification with wrong identity or JWT binding is logged out without password or company writes',async()=>{
  const cases=[
    {...session,user:{...recipientUser,id:other}},
    {...session,user:{...recipientUser,email:'wrong@example.invalid'}},
    {...session,user:{...recipientUser,email_confirmed_at:null}},
    {...session,user:{...recipientUser,is_anonymous:true}},
    {...session,refresh_token:null},
    {...session,access_token:jwt({sub:other})},
    {...session,access_token:jwt({role:'anon'})},
    {...session,access_token:jwt({session_id:'not-a-uuid'})},
  ];
  for(const value of cases){
    const {response,calls}=await fixture({expectedAccess:value.access_token,overrides:{verify:{json:value}}}).run();
    assert.ok(response.status>=400);
    assert.equal(calls.some(call=>call.method==='PUT'),false);
    assert.equal(names(calls).includes('rr_company_accept_admin'),false);
    assert.equal(mutationCount(calls,'/auth/v1/logout?scope=local'),1);
    assert.equal(names(calls).includes('rr_company_activation_abort'),true);
  }
});

test('password setup transport failure remains recoverable only after exact scoped acceptance and finalization',async()=>{
  for(const override of [{status:422,json:{error:'weak_password'}},{throws:true},{json:{id:other}}]){
    const {response,body,calls}=await fixture({overrides:{password:override}}).run();
    assert.equal(response.status,200);assert.deepEqual(body,{session:{access_token:access,refresh_token:refresh},needsPasswordSetup:true});
    assert.equal(names(calls).at(-1),'rr_company_activation_finalize');
    assert.equal(mutationCount(calls,'/auth/v1/logout?scope=local'),0);
    assert.equal(calls.some(call=>call.path.startsWith('/auth/v1/admin/users')),false);
  }
});

test('revoked invitation, wrong company and failed atomic finalization never release a session and always log it out',async()=>{
  for(const overrides of [{finalize:{status:403,json:{error:'revoked'}}},
    {finalize:{json:{ok:false}}},{finalize:{json:{ok:true,ownerId:other}}},
    {finalize:{status:503,json:{error:'fixture-secret-value'}}}]){
    const {response,body,calls}=await fixture({overrides}).run();
    assert.ok(response.status>=400);assert.deepEqual(Object.keys(body),['error']);
    assert.doesNotMatch(JSON.stringify(body),/fixture-secret|fixture-signature|refresh|password|token_hash/);
    assert.equal(mutationCount(calls,'/auth/v1/logout?scope=local'),1);
    assert.equal(names(calls).at(-1),'rr_company_activation_abort');
  }
});

test('payload, origin, credentials, expiry metadata and rate failures are bounded and fail closed',async()=>{
  for(const [requestOptions,status] of [[{rawBody:'x'.repeat(4097)},413],[{rawBody:'{'},400],
    [{headers:{'Content-Type':'text/plain'}},415],[{headers:{Origin:'https://foreign.example.invalid'}},403]]){
    const {response,calls}=await fixture().run(redeemBody,requestOptions);
    assert.equal(response.status,status);assert.equal(calls.length,0);
  }
  for(const body of [{...redeemBody,token_hash:proof},{...redeemBody,code:'000000'},
    {...redeemBody,password:'short'},{...redeemBody,password:'😀'.repeat(20)}]){
    const result=await fixture().run(body);assert.equal(result.response.status,400);assert.equal(result.calls.length,0);
  }
  const noEnv=await fixture({env:{}}).run();assert.equal(noEnv.response.status,503);assert.equal(noEnv.calls.length,0);
  const invalidExpiry=await fixture({overrides:{issue:{json:{id:invite,email,userId:recipient,expiresAt:'invalid'}}}}).run(issueBody);
  assert.equal(invalidExpiry.response.status,503);assert.ok(!Object.hasOwn(invalidExpiry.body,'code'));
  for(const [action,route] of [[issueBody,'reserve'],[redeemBody,'claim']]){
    const result=await fixture({overrides:{[route]:{status:429,json:{error:'rate'}}}}).run(action);
    assert.equal(result.response.status,429);assert.deepEqual(result.body,{error:'activation_rate_limited'});
    assert.equal(hasAuthProof(result.calls),false);
  }
});

async function ownerApi(options={}){
  const calls=[];
  const data={id:invite,email,code:formattedCode,expiresAt:new Date(Date.now()+900000).toISOString(),activationUrl};
  const handler=operatorHandler('inviteAdminCode',{url:project,key:'fixture-anon',clientFactory:()=>({
    auth:{getUser:async()=>({data:{user:{id:owner,email_confirmed_at:'2026-01-01',...options.user}}})},
    functions:{invoke:async(name,args)=>{calls.push([name,args]);return options.error?
      {error:{context:Response.json({error:'fixture-secret-value'},{status:options.error})}}:
      {data:{...data,hashed_token:proof,access_token:'fixture-owner-must-not-receive',...options.data}};}},
  })});
  const response=await handler(new Request(portal+'/api/operator/team/code',{method:'POST',
    headers:{Authorization:options.authorization??'Bearer fixture-owner','Content-Type':'application/json'},
    body:JSON.stringify(options.body||{ownerId:owner,email:' '+email.toUpperCase()+' '})}));
  assert.equal(response.headers.get('cache-control'),'no-store');
  return {response,body:await response.json(),calls,data};
}

test('owner API enforces verified session, normalizes input, maps denial and strips provider credentials',async()=>{
  const success=await ownerApi();assert.equal(success.response.status,200);assert.deepEqual(success.body,success.data);
  assert.deepEqual(success.calls,[['rr-company-activation',{body:issueBody}]]);
  for(const options of [{authorization:''},{user:{email_confirmed_at:null}},{user:{is_anonymous:true}},
    {body:{ownerId:owner,email,redirectTo:'https://foreign.example.invalid'}}]){
    const result=await ownerApi(options);assert.ok(result.response.status>=400);assert.equal(result.calls.length,0);
  }
  for(const status of [403,409,429,503]){
    const result=await ownerApi({error:status});assert.equal(result.response.status,status);
    assert.doesNotMatch(JSON.stringify(result.body),/fixture-secret|hashed_token|access_token/);
  }
  for(const data of [{email:'other@example.invalid'},{activationUrl:'https://foreign.example.invalid'},
    {code:'123456'},{expiresAt:'invalid'}]){
    const result=await ownerApi({data});assert.equal(result.response.status,503);assert.ok(!Object.hasOwn(result.body,'code'));
  }
});

async function proxy(options={}){
  const calls=[];
  const handler=companyActivationHandler({url:project,key:'fixture-anon'},{request:async(url,init)=>{
    calls.push({url,...init});
    return Response.json(options.result??{session:{...session,provider_token:'fixture-private'},needsPasswordSetup:false,
      serviceKey:'fixture-service',hashed_token:proof},{status:options.status||200});
  }});
  const {action,...payload}=redeemBody;
  const response=await handler(new Request(portal+'/api/operator/team/activate',{method:'POST',
    headers:{'Content-Type':'application/json',Origin:options.origin||portal},body:options.rawBody??JSON.stringify(options.body||payload)}));
  noCache(response);return {response,body:await response.json(),calls};
}

test('public activation proxy forwards only redemption fields and returns a strict session whitelist',async()=>{
  const {response,body,calls}=await proxy();assert.equal(response.status,200);
  assert.deepEqual(body,{session:{access_token:access,refresh_token:refresh},needsPasswordSetup:false});
  assert.equal(calls.length,1);assert.equal(calls[0].url,project+'/functions/v1/rr-company-activation');
  assert.deepEqual(JSON.parse(calls[0].body),redeemBody);assert.equal(calls[0].cache,'no-store');
  assert.deepEqual(calls[0].headers,{apikey:'fixture-anon','Content-Type':'application/json'});
  assert.doesNotMatch(JSON.stringify(body),/provider_token|serviceKey|hashed_token|fixture-service/);
});

test('proxy rejects foreign origins, caller-controlled action and oversized bodies without forwarding',async()=>{
  for(const options of [{origin:'https://foreign.example.invalid'},{rawBody:'x'.repeat(4097)},
    {body:{...redeemBody,action:'issue'}}]){
    const result=await proxy(options);assert.ok(result.response.status>=400);assert.equal(result.calls.length,0);
  }
});

test('proxy failure responses never reflect provider tokens, raw errors or malformed sessions',async()=>{
  for(const status of [400,401,403,409,429,500,502]){
    const result=await proxy({status,result:{error:'fixture-secret-value '+access,session}});
    assert.equal(result.response.status,status<500?status:503);assert.deepEqual(Object.keys(result.body),['error']);
    assert.doesNotMatch(JSON.stringify(result.body),/fixture-secret|fixture-signature|fixture-recipient-refresh|token_hash/);
  }
  for(const result of [{session:{access_token:access}},{session,needsPasswordSetup:'yes'},{}]){
    const response=await proxy({result});assert.equal(response.response.status,503);assert.ok(!Object.hasOwn(response.body,'session'));
  }
});
