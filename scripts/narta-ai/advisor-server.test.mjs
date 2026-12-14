import test from 'node:test';
import assert from 'node:assert/strict';
import {createNartaAdvisorHandler,adviceEvidenceKey} from '../../lib/narta-ai/advisor-server.js';
import {OPENAI_ENDPOINT} from '../../lib/narta-ai/control.js';
import {adviceContextIdentity,relatedAdviceEvidence} from '../../lib/narta-ai/advisor-context.js';
const owner='00000000-0000-4000-8000-000000000001',loadId='00000000-0000-4000-8000-000000000002';
const memoId='a'.repeat(64),messageId='current-message';
const env=()=>({ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',OPENAI_API_KEY:'sk-synthetic-test-12345678',ROADREADY_AI_CONTROL_TOKEN:'a'.repeat(64)});
const selection={loadId,memoId,messageId};
const row={...selection,operatorId:'operator-1',loadStatus:'assigned',archived:false,category:'count_check',quote:'Please take cargo photos.'};
const advice={risk:'Missing evidence',recommended:'Driver takes authorized photos',alternative:'Ask dispatch',proof:'Current photos',draft:''};
const req=(body=selection,auth=true)=>new Request('https://example.invalid/api/narta-ai/advice',{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer synthetic'}:{})},body:JSON.stringify(body)});
const json=(x,status=200)=>Response.json(x,{status});
function fixture({ownerStatus=200,rows=[row],budget=true,quota=true,output=advice,providerFailure=false,finishFailure=false,providerGate}={}){
 const calls=[],cache=new Map();const fetcher=async(url,o={})=>{
  const body=o.body?JSON.parse(o.body):null;calls.push({url,body});
  if(url.endsWith('rr_company_ai_control_status'))return json({enabled:true,provisioned:true},ownerStatus);
  if(url.endsWith('/auth/v1/user'))return json({id:owner});
  if(url.endsWith('rr_company_broker_memo_inbox'))return json(rows);
  if(url.endsWith('rr_company_ai_advice_claim')){
   const existing=cache.get(body.p_key);
   if(existing)return json(existing.advice?{status:'completed',advice:existing.advice}:{status:'pending'});
   cache.set(body.p_key,{claim:body.p_claim});return json({status:'acquired'});
  }
  if(url.endsWith('rr_company_ai_advice_finish')){
   if(finishFailure)return json(false);
   const x=cache.get(body.p_key);if(!x||x.claim!==body.p_claim)return json(false);x.advice=body.p_advice;return json(true);
  }
  if(url.endsWith('rr_company_ai_advice_release')){const x=cache.get(body.p_key);if(x?.claim===body.p_claim&&!x.advice)cache.delete(body.p_key);return json(true);}
  if(url.endsWith('rr_company_broker_requirement_reserve_ai'))return json(quota);
  if(url.endsWith('rr_ai_budget_reserve'))return json(budget);
  if(url===OPENAI_ENDPOINT){if(providerGate)await providerGate;if(providerFailure)throw Error('lost provider response');return json({usage:{prompt_tokens:1100,completion_tokens:90},choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});}
  if(url.endsWith('rr_ai_budget_settle'))return json(true);
  throw Error('Unexpected external action '+url);
 };
 return {handler:createNartaAdvisorHandler({env,fetcher}),calls,cache};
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
test('unchanged evidence reuses persisted advice before both quotas; changed source gets its own claim',async()=>{
 const rows=[{...row},{...row,memoId:'b'.repeat(64),messageId:'related',quote:'Current related fact'}];
 const f=fixture({rows});const first=await f.handler(req());assert.equal(first.status,200);
 const contextKey=adviceContextIdentity(rows[0],relatedAdviceEvidence(rows[0],rows));
 assert.equal((await first.json()).contextKey,contextKey);
 rows.reverse();
 const repeated=await f.handler(req());assert.equal(repeated.status,200);const saved=await repeated.json();assert.equal(saved.cached,true);assert.equal(saved.contextKey,contextKey);
 assert.equal(f.calls.filter(x=>x.url===OPENAI_ENDPOINT).length,1);
 assert.equal(f.calls.filter(x=>x.url.endsWith('rr_company_broker_requirement_reserve_ai')).length,1);
 assert.equal(f.calls.filter(x=>x.url.endsWith('rr_ai_budget_reserve')).length,1);
 rows[0].quote='Changed related source';assert.equal((await f.handler(req())).status,200);
 assert.equal(f.calls.filter(x=>x.url===OPENAI_ENDPOINT).length,2);
});
test('concurrent requests and unknown provider outcomes retain one durable attempt',async()=>{
 let unblock;const providerGate=new Promise(resolve=>{unblock=resolve;});const f=fixture({providerGate});
 const first=f.handler(req());
 for(let n=0;n<30&&!f.calls.some(x=>x.url===OPENAI_ENDPOINT);n++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal((await f.handler(req())).status,409);unblock();assert.equal((await first).status,200);
 assert.equal(f.calls.filter(x=>x.url===OPENAI_ENDPOINT).length,1);
 for(const options of [{providerFailure:true},{finishFailure:true},{output:{...advice,send:true}}]){
  const lost=fixture(options);await lost.handler(req());assert.equal((await lost.handler(req())).status,409);
  assert.equal(lost.calls.filter(x=>x.url===OPENAI_ENDPOINT).length,1);
  assert.equal(lost.calls.some(x=>x.url.endsWith('rr_company_ai_advice_release')),false);
 }
});
test('pre-provider quota refusal releases only its own claim without paying',async()=>{
 const f=fixture({quota:false});assert.equal((await f.handler(req())).status,429);
 assert.equal(f.cache.size,0);assert.ok(f.calls.some(x=>x.url.endsWith('rr_company_ai_advice_release')));
 assert.equal(f.calls.some(x=>x.url===OPENAI_ENDPOINT),false);
});
test('advice identity separates owner, assignment, evidence, status and model',()=>{
 const context={actor:owner,item:row,related:[],model:'pinned-model'};
 const original=adviceEvidenceKey(context);
 for(const change of [{actor:'other-owner'},{model:'new-model'},
  {item:{...row,operatorId:'reassigned'}},{item:{...row,quote:'Changed instruction'}},
  {item:{...row,loadStatus:'picked_up'}},{related:[{...row,memoId:'c'.repeat(64),messageId:'related'}]}])
  assert.notEqual(adviceEvidenceKey({...context,...change}),original);
});
test('bounded related context keeps newest resolution ahead of old and undated evidence',async()=>{
 const rows=[row,...Array.from({length:8},(_,i)=>({...row,memoId:String(i).repeat(64),messageId:'related-'+i,
  quote:i===7?'CURRENT BROKER RESOLUTION':i===0?'OLDEST REQUEST':'Current context '+i,
  receivedAt:'2026-12-13T10:0'+i+':00Z'})),
  {...row,memoId:'0'.repeat(64),messageId:'undated',quote:'MISSING TIMESTAMP'},
  {...row,memoId:'0'.repeat(64),messageId:'invalid-date',quote:'INVALID TIMESTAMP',receivedAt:'bad date'}];
 const f=fixture({rows});assert.equal((await f.handler(req())).status,200);
 const content=f.calls.find(x=>x.url===OPENAI_ENDPOINT).body.messages[1].content;
 assert.match(content,/CURRENT BROKER RESOLUTION/);
 assert.doesNotMatch(content,/OLDEST REQUEST|MISSING TIMESTAMP|INVALID TIMESTAMP/);
 const context=JSON.parse(content).related;assert.equal(context.length,6);
 assert.equal(context[0].quote,'CURRENT BROKER RESOLUTION');
 rows.reverse();const repeat=await f.handler(req());assert.equal((await repeat.json()).cached,true);
 assert.equal(f.calls.filter(x=>x.url===OPENAI_ENDPOINT).length,1);
});
