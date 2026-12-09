import assert from 'node:assert/strict';
import test from 'node:test';
import {operatorHandler} from '../../lib/rr-lease/operator-api.js';
import {companyInvitationUrl} from '../../lib/rr-lease/company-invitation.js';

const owner='10000000-0000-4000-8000-000000000001';
const invite='10000000-0000-4000-8000-000000000007';
const mailbox='manager@example.invalid';
const expected='https://owner-op-road-ready.vercel.app/operator?company=1&invite='+invite;

async function requestLink({body={ownerId:owner,email:mailbox},verified=true,anonymous=false,rpcError=null,result=invite,authorization='Bearer caller'}={}) {
  const calls=[];
  const handler=operatorHandler('inviteAdminLink',{
    url:'https://example.supabase.co',key:'anon-fixture',clientFactory:(_url,_key,config)=>{
      assert.equal(config.global.headers.Authorization,'Bearer caller');
      return {
        auth:{getUser:async token=>{
          calls.push(['getUser',token]);
          return {data:{user:{id:owner,is_anonymous:anonymous,email_confirmed_at:verified?'2026-01-01T00:00:00Z':null}}};
        }},
        rpc:async(name,args)=>{calls.push([name,args]);return {data:result,error:rpcError};},
        functions:{invoke:()=>{throw Error('Copying a link must not call the email service.');}},
      };
    },
  });
  const response=await handler(new Request('https://untrusted-origin.invalid/api/operator/team/link',{
    method:'POST',headers:{...(authorization?{Authorization:authorization}:{}),'Content-Type':'application/json','X-Forwarded-Host':'untrusted-origin.invalid'},
    body:JSON.stringify(body),
  }));
  return {response,calls,data:await response.json()};
}

test('a link creates or reuses only a caller-authorized membership and exposes no sign-in credentials',async()=>{
  for(let attempt=0;attempt<2;attempt++) {
    const {response,calls,data}=await requestLink({body:{ownerId:owner,email:'  MANAGER@example.invalid  '}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.deepEqual(calls,[['getUser','caller'],['rr_company_invite_admin',{p_owner:owner,p_email:mailbox}]]);
    assert.deepEqual(data,{id:invite,email:mailbox,url:expected});
    const url=new URL(data.url);
    assert.equal(url.hash,'');
    assert.deepEqual([...url.searchParams.keys()],['company','invite']);
  }
});

test('signed-out, unverified and anonymous users cannot issue an invitation link',async()=>{
  for(const options of [{authorization:''},{verified:false},{anonymous:true}]) {
    const {response,calls}=await requestLink(options);
    assert.equal(response.status,401);
    assert.ok(calls.every(([name])=>name==='getUser'));
  }
});

test('the membership RPC denies another company and errors never return a link',async()=>{
  for(const [code,status] of [['42501',403],['22023',400],['23505',409],['XX000',500]]) {
    const {response,data}=await requestLink({rpcError:{code,message:'Synthetic rejection'}});
    assert.equal(response.status,status);
    assert.ok(!Object.hasOwn(data,'url'));
  }
});

test('bad recipient, caller redirect fields and malformed membership results cannot produce a link',async()=>{
  for(const body of [
    {ownerId:owner,email:'one@example.invalid,two@example.invalid'},
    {ownerId:owner,email:'manager@example.invalid\nBcc:extra@example.invalid'},
    {ownerId:'bad-owner',email:mailbox},
    {ownerId:owner,email:mailbox,redirectTo:'https://foreign.invalid'},
    {ownerId:owner,email:mailbox,token_hash:'credential'},
  ]) {
    const {response,calls,data}=await requestLink({body});
    assert.equal(response.status,400);
    assert.equal(calls.length,1);
    assert.ok(!Object.hasOwn(data,'url'));
  }
  for(const result of [null,{},'not-an-invitation',invite+'#token_hash=secret']) {
    const {response,data}=await requestLink({result});
    assert.equal(response.status,503);
    assert.ok(!Object.hasOwn(data,'url'));
  }
});

test('known pending links use only the production driver entry and a canonical UUID',()=>{
  assert.equal(companyInvitationUrl(invite.toUpperCase()),expected);
  for(const id of ['',null,invite+'&email=someone@example.invalid',invite+'#token_hash=x','https://foreign.invalid']) {
    assert.throws(()=>companyInvitationUrl(id));
  }
});
