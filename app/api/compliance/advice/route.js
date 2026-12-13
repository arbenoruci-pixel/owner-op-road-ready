import {authorizeReader,complianceGatewayConfiguration} from '../../../../lib/reader-ai/server.js';
import {portalProject,portalPublicKey} from '../../../../lib/rr-lease/portal-project.js';
import {validateAiIssues,validateAiPlan,AI_RATIONALES,LEARNING_VERSION,learnedPlan} from '../../../operator/complianceSmartCore.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const prompt='Prioritize trucking compliance review issue codes. Return every supplied code exactly once with one allowed rationale. These are unverified review tasks, not findings of violations. Favor safety, required deadlines, obtaining original evidence and lawful corrections. Never suggest deletion or concealment of records, or falsification. No data mutation. Do not invent facts.';
async function readInput(req){
 if(!req.headers.get('content-type')?.startsWith('application/json')||!req.body)throw Error('invalid_issues');
 const reader=req.body.getReader(),parts=[];let n=0;
 try{while(true){const {value,done}=await reader.read();if(done)break;n+=value.byteLength;if(n>4096)throw Error('invalid_issues');parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 const body=JSON.parse(Buffer.concat(parts).toString('utf8'));
 if(Object.keys(body||{}).sort().join(',')!=='issues,operatorId'||typeof body.operatorId!=='string'||!/^[0-9a-f-]{36}$/i.test(body.operatorId))throw Error('invalid_issues');
 return {operatorId:body.operatorId,issues:validateAiIssues(body.issues)};
}
export async function POST(req){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000),abort=()=>controller.abort();
 req.signal.addEventListener('abort',abort,{once:true});
 try{
  if(req.signal.aborted)throw Error('cancelled');
  await authorizeReader({headers:req.headers,signal:controller.signal});
  const body=await readInput(req);
  // Recheck approved memory server-side before a paid request, including direct API retries.
  const memory=await fetch(portalProject+'/rest/v1/rpc/rr_compliance_learning',{method:'POST',cache:'no-store',signal:controller.signal,headers:{apikey:portalPublicKey,Authorization:req.headers.get('authorization'),'Content-Type':'application/json'},body:JSON.stringify({p_operator_id:body.operatorId,p_version:LEARNING_VERSION,p_issues:body.issues,p_action:'lookup',p_plan:null})});
  if(!memory.ok)return reply({ok:false,error:memory.status===401||memory.status===403?'access_denied':'unavailable'},memory.status===401||memory.status===403?403:503);
  const cached=learnedPlan(await memory.json(),body.issues);
  if(cached)return reply({ok:true,priorities:cached,reused:true});
  const config=complianceGatewayConfiguration(process.env,req);
  if(!config)return reply({ok:false,error:'not_configured'},503);
  const claim=await fetch(portalProject+'/rest/v1/rpc/rr_compliance_claim_ai',{method:'POST',cache:'no-store',signal:controller.signal,headers:{apikey:portalPublicKey,Authorization:req.headers.get('authorization'),'Content-Type':'application/json'},body:JSON.stringify({p_operator_id:body.operatorId})});
  if(!claim.ok)return reply({ok:false,error:'access_denied'},403);
  if(await claim.json()!==true)return reply({ok:false,error:'daily_limit'},429);
  const response=await fetch('https://ai-gateway.vercel.sh/v1/chat/completions',{method:'POST',cache:'no-store',signal:controller.signal,headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify({
   model:config.model,stream:false,max_completion_tokens:1000,
   messages:[{role:'system',content:prompt},{role:'user',content:JSON.stringify(body.issues)}],
   response_format:{type:'json_schema',json_schema:{name:'compliance_priority_review',strict:true,schema:{type:'object',additionalProperties:false,required:['priorities'],properties:{priorities:{type:'array',items:{type:'object',additionalProperties:false,required:['code','rationale'],properties:{code:{type:'string',enum:body.issues.map(i=>i.code)},rationale:{type:'string',enum:AI_RATIONALES}}}}}}}}
  })});
  if(!response.ok)return reply({ok:false,error:'provider_unavailable'},503);
  const choice=(await response.json()).choices?.[0];
  if(choice?.finish_reason!=='stop'||choice.message?.refusal)return reply({ok:false,error:'invalid_ai_result'},502);
  const priorities=validateAiPlan(JSON.parse(choice.message.content),body.issues);
  return reply({ok:true,priorities,reused:false});
 }catch(e){return reply({ok:false,error:e.message==='invalid_issues'?'invalid_issues':'unavailable'},e.message==='invalid_issues'?400:503);}
 finally{clearTimeout(timer);req.signal.removeEventListener('abort',abort);}
}
