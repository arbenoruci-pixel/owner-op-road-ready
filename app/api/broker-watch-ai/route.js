import {createHash} from 'node:crypto';
import {readerAiConfiguration} from '../../../lib/reader-ai/server.js';
import {CATEGORIES} from '../../../lib/broker-requirements/core.js';
import {brokerRolePrompt} from '../../../lib/narta-ai/company-policy.js';
import {PROVIDER_OPTIONS,reserveAiBudget,recordAiUsage,settleAiBudget} from '../../../lib/narta-ai/control.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const cloud='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const publicKey='sb_publishable_YP8uKzWiV-l-ZiJhy9smbQ_hmbEPBrb';
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
async function readBounded(request){
  const reader=request.body?.getReader();
  if(!reader)throw Error('body');
  const parts=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>16000)throw Error('size');parts.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
export function createBrokerWatchAIHandler({env=()=>process.env,fetcher=fetch}={}){
 return async function POST(request){
  let config,reservation;
  try{
    const input=await readBounded(request),clauses=input?.clauses;
    if(!/^[a-f0-9]{64}$/.test(input?.ticket||'')||!Array.isArray(clauses)||clauses.length<1||clauses.length>12||
       clauses.some((c,i)=>!c||c.id!==i||typeof c.text!=='string'||!c.text.trim()||c.text.length>500||Object.keys(c).length!==2)||
       Object.keys(input).length!==2)return reply({error:'Invalid request'},400);
    config=readerAiConfiguration(env(),request);
    if(config?.provider!=='openai')return reply({error:'AI unavailable'},503);
    const hash=createHash('sha256').update(JSON.stringify(clauses)).digest('hex');
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(17000)]);
    const quota=await fetcher(cloud+'/rest/v1/rpc/rr_broker_operational_ai_consume',{
      method:'POST',headers:{apikey:publicKey,'Content-Type':'application/json'},body:JSON.stringify({p_ticket:input.ticket,p_hash:hash}),signal,cache:'no-store',redirect:'error'
    });
    if(!quota.ok||await quota.json()!==true)return reply({error:'AI authorization or budget unavailable'},403);
    reservation=await reserveAiBudget({config,fetcher,actor:null,module:'broker_watch',calls:1,signal});
    const choices=Object.keys(CATEGORIES);
    const schema={type:'object',additionalProperties:false,required:['categories'],properties:{categories:{
      type:'array',items:{type:'object',additionalProperties:false,required:['id','category'],properties:{id:{type:'integer'},category:{type:'string',enum:choices}}}
    }}};
    const r=await fetcher(config.endpoint,{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},cache:'no-store',redirect:'error',signal,
      body:JSON.stringify({...PROVIDER_OPTIONS,model:config.model,stream:false,max_completion_tokens:600,messages:[
        {role:'system',content:brokerRolePrompt(CATEGORIES)},
        {role:'user',content:JSON.stringify(clauses)}
      ],response_format:{type:'json_schema',json_schema:{name:'broker_operational_categories',strict:true,schema}}})});
    if(!r.ok)return reply({error:'AI unavailable'},503);
    const result=await r.json(),completion=result.choices?.[0];recordAiUsage(reservation,result);
    if(completion?.finish_reason!=='stop'||completion.message?.refusal)return reply({error:'Incomplete classification'},502);
    const parsed=JSON.parse(completion.message.content),suggestions={};
    if(!Array.isArray(parsed.categories)||parsed.categories.length>clauses.length)return reply({error:'Invalid classification'},502);
    for(const row of parsed.categories){
      if(!Number.isInteger(row?.id)||row.id<0||row.id>=clauses.length||!choices.includes(row.category)||Object.hasOwn(suggestions,row.id))return reply({error:'Invalid classification'},502);
      suggestions[row.id]=row.category;
    }
    return reply({suggestions});
  }catch(error){return reply({error:'AI classification unavailable'},error?.limitScope==='company_ai_budget'&&error.status===429?429:503);}
  finally{if(reservation)await settleAiBudget({config,reservation,fetcher});}
 };
}
export const POST=createBrokerWatchAIHandler();
