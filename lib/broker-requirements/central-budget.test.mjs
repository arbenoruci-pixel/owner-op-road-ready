import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrokerWatchAIHandler} from './watch-ai-server.js';
import {classifyNewBrokerClauses} from './ai-server.js';
import {OPENAI_ENDPOINT} from '../narta-ai/control.js';
const env={ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',OPENAI_API_KEY:'sk-synthetic-test-12345678',ROADREADY_AI_CONTROL_TOKEN:'a'.repeat(64)};
const actor='00000000-0000-4000-8000-000000000001';
const input={clauses:[{id:0,text:'Please provide the document'}]};
const request=()=>new Request('https://example.invalid/api/broker-watch-ai',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer synthetic'},body:JSON.stringify({...input,ticket:'b'.repeat(64)})});
const json=(value,status=200)=>new Response(JSON.stringify(value),{status});
const output={usage:{prompt_tokens:900,completion_tokens:40},choices:[{finish_reason:'stop',message:{content:'{"categories":[{"id":0,"category":"other"}]}'}}]};
test('scheduled broker AI requires a one-use ticket followed by the central spend reservation',async()=>{
  const calls=[];const handler=createBrokerWatchAIHandler({env:()=>env,fetcher:async(url,o)=>{
    calls.push({url,body:JSON.parse(o.body)});
    if(url.endsWith('rr_broker_operational_ai_consume')||url.endsWith('rr_ai_budget_reserve')||url.endsWith('rr_ai_budget_settle'))return json(true);
    assert.equal(url,OPENAI_ENDPOINT);return json(output);
  }});
  const r=await handler(request());assert.equal(r.status,200);assert.equal((await r.json()).suggestions[0],'other');
  assert.match(calls[0].url,/rr_broker_operational_ai_consume$/);
  assert.match(calls[1].url,/rr_ai_budget_reserve$/);assert.equal(calls[1].body.p_module,'broker_watch');assert.equal(calls[1].body.p_actor,null);
  assert.equal(calls[2].url,OPENAI_ENDPOINT);assert.match(calls[3].url,/rr_ai_budget_settle$/);
});
test('invalid ticket or paused budget blocks scheduled inference',async()=>{
  for(const refused of ['rr_broker_operational_ai_consume','rr_ai_budget_reserve']){
    const urls=[];const handler=createBrokerWatchAIHandler({env:()=>env,fetcher:async(url)=>{urls.push(url);return json(!url.endsWith(refused));}});
    const result=await handler(request());assert.ok([403,429].includes(result.status));
    assert.ok(!urls.includes(OPENAI_ENDPOINT));
  }
});
test('manual review uses the same budget and verified actor',async()=>{
  const calls=[];const result=await classifyNewBrokerClauses({request:request(),input,env,actor,fetcher:async(url,o)=>{
    calls.push({url,body:JSON.parse(o.body)});
    if(url===OPENAI_ENDPOINT)return json(output);
    return json(true);
  }});
  assert.equal(result.suggestions[0],'other');
  assert.match(calls[0].url,/rr_company_broker_requirement_reserve_ai$/);
  assert.match(calls[1].url,/rr_ai_budget_reserve$/);assert.equal(calls[1].body.p_actor,actor);assert.equal(calls[1].body.p_module,'broker_review');
  assert.equal(calls[2].url,OPENAI_ENDPOINT);assert.match(calls[3].url,/rr_ai_budget_settle$/);
});
test('manual review stops before inference when either the preflight or shared reservation is refused',async()=>{
  for(const refused of ['rr_company_broker_requirement_reserve_ai','rr_ai_budget_reserve']){
    const urls=[];
    await assert.rejects(classifyNewBrokerClauses({request:request(),input,env,actor,fetcher:async url=>{
      urls.push(url);return json(!url.endsWith(refused));
    }}),error=>error.status===429&&/daily or cycle budget/.test(error.message));
    assert.ok(urls.at(-1).endsWith(refused));
    assert.ok(!urls.includes(OPENAI_ENDPOINT));
  }
});
test('new broker AI never silently charges the legacy gateway',async()=>{
  let calls=0;
  const legacy={READER_AI_ENABLED:'true',READER_AI_GATEWAY_KEY:'synthetic',READER_AI_MODEL:'google/gemini-2.5-flash'};
  const result=await createBrokerWatchAIHandler({env:()=>legacy,fetcher:async()=>{calls++;return json(true);}})(request());
  assert.equal(result.status,503);
  await assert.rejects(classifyNewBrokerClauses({request:request(),input,env:legacy,actor,fetcher:async()=>{calls++;return json(true);}}));
  assert.equal(calls,0);
});
