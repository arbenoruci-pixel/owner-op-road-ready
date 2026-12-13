// Direct OpenAI credit routing. No automatic paid provider fallback.
// Secrets are server-only; the database reserves quota before inference.
import {randomUUID} from 'node:crypto';
export const OPENAI_ENDPOINT='https://api.openai.com/v1/chat/completions';
export const OPENAI_MODEL='gpt-5.4-mini-2026-03-17';
export const PROVIDER_OPTIONS=Object.freeze({store:false,reasoning_effort:'none',service_tier:'default'});
const CLOUD='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const PUBLIC_KEY='sb_publishable_YP8uKzWiV-l-ZiJhy9smbQ_hmbEPBrb';
const tokenPattern=/^[a-f0-9]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=(code,status)=>Object.assign(Error(code),{code,status,limitScope:'company_ai_budget'});

// Trim only surrounding whitespace introduced by secret-entry forms. Never
// repair or guess missing characters, change the model, or bypass the gate.
const trimSecret=value=>typeof value==='string'?value.trim():'';
function directConfigurationIssue(env){
  const key=trimSecret(env.OPENAI_API_KEY);
  const controlToken=trimSecret(env.ROADREADY_AI_CONTROL_TOKEN);
  if(!key)return 'openai_key_missing';
  if(!/^sk-[a-zA-Z0-9_-]{12,}$/.test(key))return 'openai_key_format';
  if(!controlToken)return 'control_token_missing';
  if(!tokenPattern.test(controlToken))return 'control_token_format';
  if(env.ROADREADY_OPENAI_MODEL&&env.ROADREADY_OPENAI_MODEL!==OPENAI_MODEL)return 'model_config_mismatch';
  return null;
}
export function selectDirectProvider(env){
  if(!env.ROADREADY_AI_PROVIDER||env.ROADREADY_AI_PROVIDER==='gateway')return undefined;
  if(env.ROADREADY_AI_PROVIDER!=='openai'||env.READER_AI_ENABLED!=='true')return null;
  if(directConfigurationIssue(env))return null;
  return {provider:'openai',endpoint:OPENAI_ENDPOINT,model:OPENAI_MODEL,key:trimSecret(env.OPENAI_API_KEY),controlToken:trimSecret(env.ROADREADY_AI_CONTROL_TOKEN)};
}
export async function reserveAiBudget({config,fetcher=fetch,actor,module,calls,signal,id=randomUUID()}){
  if(config?.provider!=='openai'||!tokenPattern.test(config.controlToken||'')||(!uuid.test(actor||'')&&!(module==='broker_watch'&&actor===null))||
     !['reader_classify','reader_extract','reader_read','broker_watch','broker_review'].includes(module)||
     !Number.isInteger(calls)||calls<1||calls>2||!uuid.test(id))throw fail('not_configured',503);
  let response;
  try{
    response=await fetcher(CLOUD+'/rest/v1/rpc/rr_ai_budget_reserve',{
      method:'POST',redirect:'error',cache:'no-store',signal,headers:{apikey:PUBLIC_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({p_token:config.controlToken,p_id:id,p_actor:actor,p_module:module,p_calls:calls})
    });
    if(!response.ok)throw fail('unavailable',503);
    const result=await response.json();
    if(result!==true)throw fail('limit_reached',429);
  }catch(error){
    if(error?.limitScope==='company_ai_budget')throw error;
    throw fail('unavailable',503);
  }
  return {id,calls,usage:[]};
}
export function recordAiUsage(reservation,raw){
  if(!reservation)return;
  const u=raw?.usage;
  // An absent/malformed usage report is never treated as zero cost.
  if(!u||!Number.isSafeInteger(u.prompt_tokens)||u.prompt_tokens<1||u.prompt_tokens>400000||
    !Number.isSafeInteger(u.completion_tokens)||u.completion_tokens<0||u.completion_tokens>2200)return;
  reservation.usage.push({prompt:u.prompt_tokens,completion:u.completion_tokens});
}
export async function settleAiBudget({config,reservation,fetcher=fetch}){
  // Unknown/partial/failed requests retain the conservative reservation.
  if(!reservation||reservation.usage.length!==reservation.calls)return false;
  const totals=reservation.usage.reduce((a,u)=>({prompt:a.prompt+u.prompt,completion:a.completion+u.completion}),{prompt:0,completion:0});
  const signal=AbortSignal.timeout(2000);
  try{
    const response=await fetcher(CLOUD+'/rest/v1/rpc/rr_ai_budget_settle',{
      method:'POST',redirect:'error',cache:'no-store',signal,headers:{apikey:PUBLIC_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({p_token:config.controlToken,p_id:reservation.id,p_prompt_tokens:totals.prompt,p_completion_tokens:totals.completion})
    });
    return response.ok&&await response.json()===true;
  }catch{return false;}
}

// A deliberate owner-only setup check: authenticate against the existing
// company status RPC, verify the read-only budget token, then retrieve model
// metadata. This endpoint never calls completions or creates a reservation.
export function createNartaSetupHandler({env=()=>process.env,fetcher=fetch}={}){
  const reply=(reason,status=200)=>Response.json({ready:reason==='verified',reason},
    {status,headers:{'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store'}});
  return async function GET(request){
    const authorization=request.headers.get('authorization')||'';
    if(authorization.length>8192||!/^Bearer [^\s]+$/.test(authorization))return reply('owner_required',401);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(6000)]);
    const rpc=async(name,body)=>fetcher(CLOUD+'/rest/v1/rpc/'+name,{
      method:'POST',redirect:'error',cache:'no-store',signal,
      headers:{apikey:PUBLIC_KEY,authorization,'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    try{
      const owner=await rpc('rr_company_ai_control_status',{});
      if(!owner.ok)return reply(owner.status===401||owner.status===403?'owner_required':'verification_unavailable',owner.status===401||owner.status===403?403:503);
      const status=await owner.json();
      if(!status||typeof status.provisioned!=='boolean')return reply('verification_unavailable',503);
      if(!status.provisioned)return reply('unprovisioned');
      const settings=env();
      if(!settings.ROADREADY_AI_PROVIDER||settings.ROADREADY_AI_PROVIDER==='gateway')return reply('legacy_mode');
      if(settings.ROADREADY_AI_PROVIDER!=='openai'||settings.READER_AI_ENABLED!=='true')return reply('disabled');
      const issue=directConfigurationIssue(settings);
      if(issue){
        // Only fixed reason codes, after owner authentication. No secret values,
        // prefixes, lengths, headers or provider response bodies are logged.
        console.info('[Narta AI setup] '+issue);
        return reply(issue);
      }
      const config=selectDirectProvider(settings);
      if(!config)return reply('missing_configuration');
      const budget=await rpc('rr_company_ai_setup_check',{p_token:config.controlToken});
      if(!budget.ok||await budget.json()!==true)return reply('budget_gate_unverified');
      const model=await fetcher('https://api.openai.com/v1/models/'+encodeURIComponent(OPENAI_MODEL),{
        method:'GET',redirect:'error',cache:'no-store',signal,headers:{Authorization:'Bearer '+config.key}
      });
      if(!model.ok)return reply([401,403,404].includes(model.status)?'model_access_denied':'model_unavailable');
      const details=await model.json();
      if(details?.object!=='model'||details.id!==OPENAI_MODEL)return reply('model_unavailable');
      return reply('verified');
    }catch{return reply('verification_unavailable',503);}
  };
}
