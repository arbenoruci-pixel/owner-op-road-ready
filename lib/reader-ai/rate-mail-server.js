import {createHash} from 'node:crypto';
import {selectDirectProvider,PROVIDER_OPTIONS,reserveAiBudget,recordAiUsage,settleAiBudget} from '../narta-ai/control.js';
import {rateMailRequest,normalizeRateMailResponse} from './rate-mail.js';

const consume='https://ghwkcgczuwctzxsxmqzx.supabase.co/rest/v1/rpc/rr_rate_mail_ai_consume';
const publicKey='sb_publishable_YP8uKzWiV-l-ZiJhy9smbQ_hmbEPBrb';
const limit=4*1024*1024;
const hex=/^[a-f0-9]{64}$/;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store'}});
async function original(request,sha256,signal){
  if(!request.body||request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/pdf'||
     Number(request.headers.get('content-length'))>limit)return null;
  const reader=request.body.getReader(),parts=[];
  const stop=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',stop,{once:true});
  let size=0;
  try{
    while(!signal.aborted){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>limit){stop();return null;}
      parts.push(value);
    }
    signal.throwIfAborted();
  }finally{signal.removeEventListener('abort',stop);reader.releaseLock();}
  const pdf=Buffer.concat(parts);
  if(pdf.subarray(0,5).toString('latin1')!=='%PDF-'||
     !/%%EOF[\x00\t\n\f\r ]*$/.test(pdf.subarray(-1024).toString('latin1'))||
     createHash('sha256').update(pdf).digest('hex')!==sha256)return null;
  return pdf;
}

// The mail worker can request one bounded read with a one-time ticket tied to
// the verified attachment digest. This endpoint has no dispatch credentials.
export function createRateMailAIHandler({env=()=>process.env,fetcher=fetch}={}){
  return async function POST(request){
    let config,reservation;
    try{
      const ticket=request.headers.get('x-rate-ticket'),sha256=request.headers.get('x-rate-sha256');
      if(!hex.test(ticket)||!hex.test(sha256))return reply({error:'rate_invalid_request'},400);
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(39000)]);
      const pdf=await original(request,sha256,signal);
      if(!pdf)return reply({error:'rate_invalid_pdf'},400);
      config=selectDirectProvider(env());
      if(config?.provider!=='openai')return reply({error:'rate_ai_unavailable'},503);
      const post={method:'POST',redirect:'error',cache:'no-store',signal};
      const authorized=await fetcher(consume,{...post,headers:{apikey:publicKey,'Content-Type':'application/json'},
        body:JSON.stringify({p_ticket:ticket,p_hash:sha256})});
      if(!authorized.ok||await authorized.json()!==true)return reply({error:'rate_ticket_denied'},403);
      reservation=await reserveAiBudget({config,fetcher,actor:null,module:'broker_watch',calls:1,signal});
      const response=await fetcher(config.endpoint,{...post,
        headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},
        body:JSON.stringify(rateMailRequest(pdf,config,PROVIDER_OPTIONS))});
      if(!response.ok)return reply({error:'rate_ai_failed'},502);
      const result=await response.json();
      recordAiUsage(reservation,result);
      const answer=result?.choices?.[0];
      if(answer?.finish_reason!=='stop'||answer.message?.refusal||typeof answer.message?.content!=='string')
        return reply({error:'rate_review_incomplete'},422);
      try{
        const data=normalizeRateMailResponse(JSON.parse(answer.message.content));
        return reply({sha256,...data});
      }catch(e){
        return reply({error:/^rate_review_[a-z_]{1,30}$/.test(e.message)?e.message:'rate_review_schema'},422);
      }
    }catch(error){
      if(error?.limitScope==='company_ai_budget'&&error.status===429)return reply({error:'rate_ai_budget'},429);
      return reply({error:'rate_ai_unavailable'},503);
    }finally{
      // Missing usage deliberately keeps the full conservative reservation.
      if(reservation)await settleAiBudget({config,reservation,fetcher});
    }
  };
}
