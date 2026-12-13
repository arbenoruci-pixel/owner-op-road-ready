import test from 'node:test';
import assert from 'node:assert/strict';
import {selectDirectProvider,OPENAI_ENDPOINT,OPENAI_MODEL,reserveAiBudget,recordAiUsage,settleAiBudget} from '../../lib/narta-ai/control.js';
import {createAiReaderHandlers} from '../../lib/reader-ai/server.js';
import {READER_OPERATIONS_POLICY,brokerRolePrompt} from '../../lib/narta-ai/company-policy.js';
const actor='00000000-0000-4000-8000-000000000001';
const id='00000000-0000-4000-8000-000000000002';
const env={ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',OPENAI_API_KEY:'sk-synthetic-test-12345678',ROADREADY_AI_CONTROL_TOKEN:'a'.repeat(64)};
const config=selectDirectProvider(env);
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const input=()=>new Request('https://example.invalid/api/reader/classify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pageNumber:1,image:'data:image/jpeg;base64,/9j/AA==',text:'',operation:'classify'})});
test('explicit direct selection never falls back when key, secret, model or switch is invalid',()=>{
  assert.equal(config.endpoint,OPENAI_ENDPOINT);
  assert.equal(config.model,OPENAI_MODEL);
  assert.equal(selectDirectProvider({...env,OPENAI_API_KEY:''}),null);
  assert.equal(selectDirectProvider({...env,ROADREADY_AI_CONTROL_TOKEN:''}),null);
  assert.equal(selectDirectProvider({...env,ROADREADY_OPENAI_MODEL:'expensive'}),null);
  assert.equal(selectDirectProvider({...env,READER_AI_ENABLED:'false'}),null);
  assert.equal(selectDirectProvider({...env,ROADREADY_AI_PROVIDER:'off'}),null);
  assert.equal(selectDirectProvider({}),undefined);
});
test('two-pass reservation and usage settlement aggregate both calls exactly once',async()=>{
  const calls=[];const fetcher=async(url,o)=>{calls.push({url,body:JSON.parse(o.body),redirect:o.redirect});return json(true);};
  const r=await reserveAiBudget({config,fetcher,actor,module:'reader_read',calls:2,id});
  recordAiUsage(r,{usage:{prompt_tokens:900,completion_tokens:80}});
  assert.equal(await settleAiBudget({config,reservation:r,fetcher}),false);
  recordAiUsage(r,{usage:{prompt_tokens:1100,completion_tokens:120}});
  assert.equal(await settleAiBudget({config,reservation:r,fetcher}),true);
  assert.equal(calls.length,2);
  assert.equal(calls[0].body.p_calls,2);
  assert.equal(calls[1].body.p_prompt_tokens,2000);
  assert.equal(calls[1].body.p_completion_tokens,200);
  assert.equal(calls[1].body.p_id,id);
});
test('budget refusal prevents every provider call',async()=>{
  const urls=[];const handlers=createAiReaderHandlers({env:()=>env,authorize:async()=>actor,fetcher:async(url)=>{urls.push(url);return json(false);}});
  const r=await handlers.POST(input());const b=await r.json();
  assert.equal(r.status,429);assert.equal(b.diagnostic.attempted,false);
  assert.equal(urls.length,1);assert.match(urls[0],/rr_ai_budget_reserve$/);
});
test('invalid provider response leaves full reservation; no gateway fallback or retry',async()=>{
  const urls=[];const handlers=createAiReaderHandlers({env:()=>env,authorize:async()=>actor,fetcher:async(url,o)=>{
    urls.push(url);
    if(url.endsWith('rr_ai_budget_reserve'))return json(true);
    assert.equal(url,OPENAI_ENDPOINT);const body=JSON.parse(o.body);
    assert.equal(body.store,false);assert.equal(body.service_tier,'default');assert.match(body.messages[0].content,/payer requires separate source evidence/);
    return json({},402);
  }});
  const r=await handlers.POST(input());assert.equal(r.status,429);
  assert.equal(urls.length,2);assert.equal(urls[1],OPENAI_ENDPOINT);
});
test('an accepted provider result uses reported token counts, preserving local schema validation',async()=>{
  const urls=[];let settled;
  const handlers=createAiReaderHandlers({env:()=>env,authorize:async()=>actor,fetcher:async(url,o)=>{
    urls.push(url);if(url.endsWith('rr_ai_budget_reserve'))return json(true);
    if(url.endsWith('rr_ai_budget_settle')){settled=JSON.parse(o.body);return json(true);}
    assert.equal(url,OPENAI_ENDPOINT);
    return json({usage:{prompt_tokens:1200,completion_tokens:100},choices:[{finish_reason:'stop',message:{content:JSON.stringify({kind:'other',certainty:'uncertain',quality:'unreadable',mixed:false,delivery:'none',evidence:[]})}}]});
  }});
  const r=await handlers.POST(input());assert.equal(r.status,200);assert.equal((await r.json()).ok,true);
  assert.equal(settled.p_prompt_tokens,1200);assert.equal(settled.p_completion_tokens,100);
  const before=urls.length;const repeat=await handlers.POST(input());assert.equal((await repeat.json()).cached,true);assert.equal(urls.length,before);
});
test('company role policy protects records and preserves current shipment evidence',()=>{
  assert.match(READER_OPERATIONS_POLICY,/Previous loads never supply current facts/);
  const p=brokerRolePrompt({lumper:'Unloading'});
  assert.match(p,/logbooks\/HOS/);assert.match(p,/approved company memory/);
});
