import {CATEGORIES,normalizeTemplate} from './core.js';
import {readerAiConfiguration} from '../reader-ai/server.js';
import {brokerRolePrompt} from '../narta-ai/company-policy.js';
import {PROVIDER_OPTIONS,reserveAiBudget,recordAiUsage,settleAiBudget} from '../narta-ai/control.js';

// Same reader credential and model. A company-wide persisted budget must be
// reserved before a provider call; missing memory or quota fails closed.
const CLOUD_URL='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const PUBLIC_KEY='sb_publishable_YP8uKzWiV-l-ZiJhy9smbQ_hmbEPBrb';
const fail=(message,status=400)=>Object.assign(Error(message),{status});
export async function classifyNewBrokerClauses({request,input,env,actor,fetcher=fetch}){
  const clauses=input?.clauses;
  if(!Array.isArray(clauses)||clauses.length<1||clauses.length>12||
    clauses.some(x=>!x||!Number.isSafeInteger(x.id)||x.id<0||x.id>=120||typeof x.text!=='string'||!x.text.trim()||x.text.length>500)||
    new Set(clauses.map(x=>x.id)).size!==clauses.length)
    throw fail('Choose up to 12 unfamiliar clauses for AI review.');
  const config=readerAiConfiguration(env,request);
  if(config?.provider!=='openai')throw fail('Direct budget-controlled AI is unavailable. Review the clauses manually.',503);
  const quota=await fetcher(CLOUD_URL+'/rest/v1/rpc/rr_company_broker_requirement_reserve_ai',{
    method:'POST',headers:{authorization:request.headers.get('authorization'),apikey:PUBLIC_KEY,'Content-Type':'application/json'},
    body:'{}',cache:'no-store',redirect:'error',signal:request.signal
  });
  if(!quota.ok)throw fail('Office AI budget could not be verified. No AI request was made.',503);
  const budgetMessage='AI paused or insufficient daily or cycle budget for this review. Review manually.';
  if(await quota.json()!==true)throw fail(budgetMessage,429);
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(18000)]);
  const choices=Object.keys(CATEGORIES);
  const schema={type:'object',additionalProperties:false,required:['categories'],properties:{categories:{
    type:'array',items:{type:'object',additionalProperties:false,required:['id','category'],
      properties:{id:{type:'integer'},category:{type:'string',enum:choices}}}
  }}};
  const source=clauses.map(x=>({id:x.id,text:normalizeTemplate(x.text)}));
  const reservation=await reserveAiBudget({config,fetcher,actor,module:'broker_review',calls:1,signal}).catch(error=>{
    if(error.status===429)throw fail(budgetMessage,429);
    throw error;
  });
  try{
  const response=await fetcher(config.endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.key},
    cache:'no-store',redirect:'error',signal,body:JSON.stringify({
      ...PROVIDER_OPTIONS,model:config.model,stream:false,max_completion_tokens:600,
      messages:[
        {role:'system',content:brokerRolePrompt(CATEGORIES)},
        {role:'user',content:JSON.stringify(source)}
      ],response_format:{type:'json_schema',json_schema:{name:'broker_requirement_categories',strict:true,schema}}
    })});
  if(!response.ok)throw fail('AI review failed. Use manual review.',503);
  let parsed;
  try{const value=await response.json();recordAiUsage(reservation,value);const choice=value.choices?.[0];if(choice?.finish_reason!=='stop'||choice.message?.refusal)throw Error('Incomplete');parsed=JSON.parse(choice.message.content||'');}catch{throw fail('AI output could not be checked. Use manual review.',502);}
  if(!Array.isArray(parsed.categories)||parsed.categories.length>clauses.length)throw fail('AI output could not be checked.',502);
  const suggestions={},ids=new Set(clauses.map(x=>x.id));
  for(const row of parsed.categories){
    if(!row||!ids.has(row.id)||!choices.includes(row.category)||Object.hasOwn(suggestions,row.id))
      throw fail('AI returned invalid categories. Use manual review.',502);
    suggestions[row.id]=row.category;
  }
  return {suggestions,model:config.model};
  }finally{await settleAiBudget({config,reservation,fetcher});}
}
