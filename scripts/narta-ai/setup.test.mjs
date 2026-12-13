import test from 'node:test';
import assert from 'node:assert/strict';
import {createNartaSetupHandler,OPENAI_MODEL} from '../../lib/narta-ai/control.js';
const env={ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',OPENAI_API_KEY:'sk-synthetic-test-key-12345678',ROADREADY_AI_CONTROL_TOKEN:'a'.repeat(64)};
const request=(token='owner-session')=>new Request('https://example.test/api/narta-ai/setup',{headers:token?{Authorization:'Bearer '+token}:{}});
const json=(v,status=200)=>Response.json(v,{status});
function fixture(settings=env,{ownerStatus=200,provisioned=true,gate=true,modelStatus=200,model=OPENAI_MODEL}={}){
  const calls=[];
  const get=createNartaSetupHandler({env:()=>settings,fetcher:async(url,options)=>{
    calls.push({url,method:options.method});
    if(url.endsWith('/rr_company_ai_control_status')){
      assert.equal(options.headers.authorization,'Bearer owner-session');
      return json({provisioned,enabled:false},ownerStatus);
    }
    if(url.endsWith('/rr_company_ai_setup_check')){
      assert.equal(JSON.parse(options.body).p_token,env.ROADREADY_AI_CONTROL_TOKEN);
      assert.equal(options.headers.authorization,'Bearer owner-session');
      return json(gate);
    }
    assert.equal(url,'https://api.openai.com/v1/models/'+OPENAI_MODEL);
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Authorization,'Bearer '+env.OPENAI_API_KEY);
    assert.equal(options.body,undefined);
    return json({id:model,object:'model'},modelStatus);
  }});
  return {get,calls};
}
test('signed-out and non-owner requests never examine provider setup',async()=>{
  const f=fixture();
  assert.equal((await f.get(request(''))).status,401);
  assert.equal(f.calls.length,0);
  const other=fixture(env,{ownerStatus:403});
  assert.deepEqual(await (await other.get(request())).json(),{ready:false,reason:'owner_required'});
  assert.equal(other.calls.length,1);
});
test('missing configuration, gateway and unprovisioned office never access OpenAI',async()=>{
  for(const [settings,options,reason] of [[{...env,OPENAI_API_KEY:''},{},'openai_key_missing'],[{...env,OPENAI_API_KEY:'not-a-key'},{},'openai_key_format'],[{...env,ROADREADY_AI_CONTROL_TOKEN:''},{},'control_token_missing'],[{...env,ROADREADY_AI_CONTROL_TOKEN:'not-a-token'},{},'control_token_format'],[{...env,ROADREADY_OPENAI_MODEL:'unapproved'},{},'model_config_mismatch'],[{...env,ROADREADY_AI_PROVIDER:'gateway'},{},'legacy_mode'],[env,{provisioned:false},'unprovisioned']]){
    const f=fixture(settings,options);
    assert.deepEqual(await (await f.get(request())).json(),{ready:false,reason});
    assert.equal(f.calls.length,1);
  }
});
test('only the verified budget token permits a single model metadata GET; no credentials or provider details escape',async()=>{
  const denied=fixture(env,{gate:false});
  assert.deepEqual(await (await denied.get(request())).json(),{ready:false,reason:'budget_gate_unverified'});
  assert.equal(denied.calls.length,2);
  const f=fixture();
  assert.deepEqual(await (await f.get(request())).json(),{ready:true,reason:'verified'});
  assert.equal(f.calls.length,3);
  assert.equal(f.calls.some(c=>/completions|reserve|settle/.test(c.url)),false);
});
test('wrong model, denied key and provider outage fail closed',async()=>{
  for(const [options,reason] of [[{model:'wrong'},'model_unavailable'],[{modelStatus:401},'model_access_denied'],[{modelStatus:503},'model_unavailable']]){
    const f=fixture(env,options);
    assert.deepEqual(await (await f.get(request())).json(),{ready:false,reason});
    assert.equal(f.calls.length,3);
  }
});

test('surrounding whitespace in pasted secrets is normalized without bypassing the owner or budget gate',async()=>{
  const settings={...env,OPENAI_API_KEY:'  '+env.OPENAI_API_KEY+'\n',ROADREADY_AI_CONTROL_TOKEN:'\n'+env.ROADREADY_AI_CONTROL_TOKEN+' '};
  const f=fixture(settings);
  assert.deepEqual(await (await f.get(request())).json(),{ready:true,reason:'verified'});
  assert.equal(f.calls.length,3);
  const denied=fixture(settings,{gate:false});
  assert.deepEqual(await (await denied.get(request())).json(),{ready:false,reason:'budget_gate_unverified'});
  assert.equal(denied.calls.length,2);
});
