import {selectDirectProvider,PROVIDER_OPTIONS,reserveAiBudget,recordAiUsage,settleAiBudget} from './control.js';
import {createHash,randomUUID} from 'node:crypto';
import {advisorPrompt,validateAdvice,ADVICE_KEYS,ADVISOR_POLICY_VERSION} from './advisor-policy.js';
const cloud='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const publicKey='sb_publishable_YP8uKzWiV-l-ZiJhy9smbQ_hmbEPBrb';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store'}});
async function boundedInput(request){
  const reader=request.body?.getReader();if(!reader)throw Error('body');const parts=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>5000)throw Error('size');parts.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
const isActive=x=>x&&x.archived===false&&['assigned','picked_up'].includes(x.loadStatus);
function quoteForModel(x){
  return {category:String(x.category||'').slice(0,80),quote:String(x.quote||'').slice(0,1500),receivedAt:String(x.receivedAt||'').slice(0,80)};
}
function newestEvidence(a,b){
  const time=x=>{const value=Date.parse(x.receivedAt);return Number.isFinite(value)?value:-Infinity;};
  const at=time(a),bt=time(b);
  if(at!==bt)return at>bt?-1:1;
  const identity=x=>JSON.stringify([x.memoId,x.messageId,x.category,x.quote,x.receivedAt]);
  const ak=identity(a),bk=identity(b);return ak<bk?-1:ak>bk?1:0;
}
// Stable current-evidence identity: ordering an inbox differently never buys
// another analysis, while changed evidence/model/policy gets a distinct key.
export function adviceEvidenceKey({actor,item,related,model}){
  const source=x=>({loadId:x.loadId,operatorId:x.operatorId,memoId:x.memoId,messageId:x.messageId,
    loadStatus:x.loadStatus,...quoteForModel(x)});
  return createHash('sha256').update(JSON.stringify({actor,model,policy:ADVISOR_POLICY_VERSION,
    selected:source(item),related:related.map(source)})).digest('hex');
}
export function createNartaAdvisorHandler({env=()=>process.env,fetcher=fetch}={}){
  return async function POST(request){
    let input;try{input=await boundedInput(request);}catch{return reply({error:'Invalid case selection'},400);}
    if(!input||Object.keys(input).length!==3||!uuid.test(input.loadId||'')||!/^[0-9a-f]{64}$/.test(input.memoId||'')||typeof input.messageId!=='string'||!input.messageId||input.messageId.length>2048)return reply({error:'Invalid case selection'},400);
    const authorization=request.headers.get('authorization')||'';
    if(authorization.length>8192||!/^Bearer [^\s,]+$/.test(authorization))return reply({error:'Company owner required'},401);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(17000)]);
    const rpc=(name,body={},requestSignal=signal)=>fetcher(cloud+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:publicKey,authorization,'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',redirect:'error',signal:requestSignal});
    let config,reservation,claim,key,acquired=false,providerStarted=false;
    try{
      const owner=await rpc('rr_company_ai_control_status');
      if(!owner.ok)return reply({error:'Company owner required'},403);
      const status=await owner.json();
      if(status?.provisioned!==true||status.enabled!==true)return reply({error:'Direct AI is paused or unavailable. Use the local solution.'},503);
      const user=await fetcher(cloud+'/auth/v1/user',{headers:{apikey:publicKey,authorization},cache:'no-store',redirect:'error',signal});
      if(!user.ok)return reply({error:'Company owner required'},403);
      const actor=(await user.json()).id;if(!uuid.test(actor||''))return reply({error:'Company owner required'},403);
      const memo=await rpc('rr_company_broker_memo_inbox');if(!memo.ok)return reply({error:'Could not verify current evidence'},503);
      const rows=await memo.json();if(!Array.isArray(rows))return reply({error:'Could not verify current evidence'},503);
      const selected=rows.filter(x=>x?.loadId===input.loadId&&x.memoId===input.memoId&&x.messageId===input.messageId&&isActive(x));
      if(selected.length!==1)return reply({error:'Case changed. Refresh the memo before requesting advice.'},409);
      const item=selected[0],related=rows.filter(x=>x!==item&&x?.loadId===item.loadId&&x.operatorId===item.operatorId&&isActive(x))
        .sort(newestEvidence).slice(0,6);
      config=selectDirectProvider(env());if(!config)return reply({error:'Direct AI unavailable. Use the local solution.'},503);
      key=adviceEvidenceKey({actor,item,related,model:config.model});claim=randomUUID();
      const cached=await rpc('rr_company_ai_advice_claim',{p_token:config.controlToken,p_key:key,p_claim:claim});
      if(!cached.ok)return reply({error:'Saved advice could not be verified. No AI request was made.'},503);
      const cache=await cached.json();
      if(cache?.status==='completed'){
        const advice=validateAdvice(cache.advice);
        return advice?reply({advice,policy:ADVISOR_POLICY_VERSION,cached:true}):reply({error:'Saved advice is unavailable. Use the local solution.'},503);
      }
      if(cache?.status==='pending')return reply({error:'This evidence already has an analysis in progress or awaiting reconciliation. Use the local solution; no repeat AI request was made.'},409);
      if(cache?.status!=='acquired')return reply({error:'Advice authorization could not be verified. No AI request was made.'},503);
      acquired=true;
      // Existing per-owner broker AI quota and central budget: fail closed.
      const quota=await rpc('rr_company_broker_requirement_reserve_ai');
      if(!quota.ok)return reply({error:'Broker AI quota could not be verified. Use the local solution.'},503);
      if(await quota.json()!==true)return reply({error:'Daily broker AI limit reached. Use the local solution.'},429);
      reservation=await reserveAiBudget({config,fetcher,actor,module:'broker_review',calls:1,signal});
      const schema={type:'object',additionalProperties:false,required:ADVICE_KEYS,properties:Object.fromEntries(ADVICE_KEYS.map(k=>[k,{type:'string'}]))};
      providerStarted=true;
      const result=await fetcher(config.endpoint,{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},cache:'no-store',redirect:'error',signal,
        body:JSON.stringify({...PROVIDER_OPTIONS,model:config.model,stream:false,max_completion_tokens:900,messages:[
          {role:'system',content:advisorPrompt()},
          {role:'user',content:JSON.stringify({loadStatus:item.loadStatus,selected:quoteForModel(item),related:related.map(quoteForModel)})}
        ],response_format:{type:'json_schema',json_schema:{name:'narta_case_advice',strict:true,schema}}})});
      if(!result.ok)return reply({error:'AI advice unavailable. Use the local solution.'},503);
      const data=await result.json();recordAiUsage(reservation,data);const completion=data.choices?.[0];
      if(completion?.finish_reason!=='stop'||completion.message?.refusal)return reply({error:'Incomplete AI advice. Use the local solution.'},502);
      let advice;try{advice=validateAdvice(JSON.parse(completion.message.content));}catch{}
      if(!advice)return reply({error:'Invalid AI advice. Use the local solution.'},502);
      const saved=await rpc('rr_company_ai_advice_finish',{p_token:config.controlToken,p_key:key,p_claim:claim,p_advice:advice},AbortSignal.timeout(2000));
      if(!saved.ok||await saved.json()!==true)return reply({error:'AI analysis could not be saved. Its existing request is held for reconciliation; use the local solution.'},503);
      return reply({advice,policy:ADVISOR_POLICY_VERSION,cached:false});
    }catch(e){return reply({error:e?.status===429?'AI budget limit reached. Use the local solution.':'AI advice unavailable. Use the local solution.'},e?.status===429?429:503);}
    finally{
      if(reservation)await settleAiBudget({config,reservation,fetcher});
      // A known pre-provider failure can safely release the claim. Once a
      // provider request begins, any failed/uncertain outcome stays held.
      if(acquired&&!providerStarted)try{await rpc('rr_company_ai_advice_release',{p_token:config.controlToken,p_key:key,p_claim:claim},AbortSignal.timeout(2000));}catch{}
    }
  };
}
