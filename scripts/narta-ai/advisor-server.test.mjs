import test from 'node:test';
import assert from 'node:assert/strict';
import {createNartaAdvisorHandler} from '../../lib/narta-ai/advisor-server.js';
import {OPENAI_ENDPOINT} from '../../lib/narta-ai/control.js';
const owner='00000000-0000-4000-8000-000000000001',loadId='00000000-0000-4000-8000-000000000002';
const memoId='a'.repeat(64),messageId='current-message';
const env=()=>({ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',OPENAI_API_KEY:'sk-synthetic-test-12345678',ROADREADY_AI_CONTROL_TOKEN:'a'.repeat(64)});
const selection={loadId,memoId,messageId};
const row={...selection,operatorId:'operator-1',loadStatus:'assigned',archived:false,category:'count_check',quote:'Please take cargo photos.'};
const advice={risk:'Missing evidence',recommended:'Driver takes authorized photos',alternative:'Ask dispatch',proof:'Current photos',draft:''};
const req=(body=selection,auth=true)=>new Request('https://example.invalid/api/narta-ai/advice',{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer synthetic'}:{})},body:JSON.stringify(body)});
const json=(x,status=200)=>Response.json(x,{status});
function fixture({ownerStatus=200,rows=[row],budget=true,quota=true,output=advice}={}){
 const calls=[];const fetcher=async(url,o={})=>{
  calls.push({url,body:o.body?JSON.parse(o.body):null});
  if(url.endsWith('rr_company_ai_control_status'))return json({enabled:true,provisioned:true},ownerStatus);
  if(url.endsWith('/auth/v1/user'))return json({id:owner});
  if(url.endsWith('rr_company_broker_memo_inbox'))return json(rows);
  if(url.endsWith('rr_company_broker_requirement_reserve_ai'))return json(quota);
  if(url.endsWith('rr_ai_budget_reserve'))return json(budget);
  if(url===OPENAI_ENDPOINT)return json({usage:{prompt_tokens:1100,completion_tokens:90},choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});
  if(url.endsWith('rr_ai_budget_settle'))return json(true);
  throw Error('Unexpected external action '+url);
 };
 return {handler:createNartaAdvisorHandler({env,fetcher}),calls};
}
test('only current owner-visible source can request advice; no arbitrary text or sending',async()=>{
 const f=fixture({rows:[row,{...row,messageId:'related',memoId:'b'.repeat(64),quote:'Please confirm check-in.'},{...row,loadId:'00000000-0000-4000-8000-000000000009',quote:'UNRELATED_PRIVATE_LOAD'},{...row,operatorId:'different-driver',memoId:'c'.repeat(64),messageId:'other-driver',quote:'UNRELATED_DRIVER'}]});
 const res=await f.handler(req());assert.equal(res.status,200);assert.deepEqual((await res.json()).advice,advice);
 const model=f.calls.find(x=>x.url===OPENAI_ENDPOINT);
 assert.ok(model);assert.equal(model.body.store,false);
 const content=model.body.messages[1].content;assert.match(content,/Please take cargo photos/);assert.match(content,/Please confirm check-in/);assert.doesNotMatch(content,/UNRELATED/);
 assert.ok(f.calls.findIndex(x=>x.url.endsWith('rr_ai_budget_reserve'))<f.calls.findIndex(x=>x.url===OPENAI_ENDPOINT));
 assert.ok(f.calls.some(x=>x.url.endsWith('rr_ai_budget_settle')));
 assert.equal((await f.handler(req({...selection,recipient:'broker@example.invalid'}))).status,400);
});
test('unauthorized, archived, stale and quota-limited selections make no model call',async()=>{
 for(const [options,input,auth,expected] of [
  [{},selection,false,401],[{ownerStatus:403},selection,true,403],
  [{rows:[{...row,archived:true}]},selection,true,409],
  [{rows:[row,{...row,operatorId:'different-driver'}]},selection,true,409],
  [{rows:[{...row,messageId:'newer'}]},selection,true,409],
  [{quota:false},selection,true,429],[{budget:false},selection,true,429]
 ]){
  const f=fixture(options);assert.equal((await f.handler(req(input,auth))).status,expected);assert.equal(f.calls.some(x=>x.url===OPENAI_ENDPOINT),false);
 }
});
test('model output cannot grant additional actions; usage is still settled',async()=>{
 const f=fixture({output:{...advice,send:true}});assert.equal((await f.handler(req())).status,502);assert.ok(f.calls.some(x=>x.url.endsWith('rr_ai_budget_settle')));
});
