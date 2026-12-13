import test from 'node:test';
import assert from 'node:assert/strict';
import {POST} from '../../app/api/compliance/advice/route.js';
const issues=[{code:'SYNC_LOGBOOK',priority:'urgent',count:1}];
const plan=[{code:'SYNC_LOGBOOK',rationale:'recover_source'}];
const input=()=>new Request('https://fixture.invalid/api/compliance/advice',{method:'POST',headers:{Authorization:'Bearer fixture','Content-Type':'application/json'},body:JSON.stringify({operatorId:'00000000-0000-4000-8000-000000000001',issues})});
test('approved memory returns before provider configuration, budget claim or model call',async t=>{
 const original=globalThis.fetch,flag=process.env.READER_AI_ENABLED,requests=[];
 t.after(()=>{globalThis.fetch=original;if(flag===undefined)delete process.env.READER_AI_ENABLED;else process.env.READER_AI_ENABLED=flag;});
 process.env.READER_AI_ENABLED='false';
 globalThis.fetch=async(url,opts)=>{
  requests.push(new URL(url).pathname);
  if(url.endsWith('/auth/v1/user'))return Response.json({id:'fixture-owner',email_confirmed_at:'2026-01-01'});
  if(url.endsWith('/owner_op_access_v1'))return Response.json({approved:true});
  if(url.endsWith('/rr_compliance_learning')){assert.equal(JSON.parse(opts.body).p_action,'lookup');return Response.json({rule_version:'smart-priority-v1',approved_at:'2026-12-12',priorities:plan});}
  assert.fail('Unexpected external call '+url);
 };
 const result=await POST(input());
 assert.equal(result.status,200);assert.deepEqual(await result.json(),{ok:true,priorities:plan,reused:true});
 assert.equal(requests.length,3);
});
test('lookup denial does not spend or disclose advice',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 let n=0;globalThis.fetch=async url=>{n++;if(url.endsWith('/auth/v1/user'))return Response.json({id:'fixture-driver',email_confirmed_at:'2026-01-01'});if(url.endsWith('/owner_op_access_v1'))return Response.json({approved:true});if(url.endsWith('/rr_compliance_learning'))return Response.json({}, {status:403});assert.fail('Unexpected call');};
 const result=await POST(input());assert.equal(result.status,403);assert.equal(n,3);
});
