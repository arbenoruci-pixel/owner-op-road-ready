import {automaticBrokerMail} from '../_shared/broker-thread-route.js';
import {portal,project,rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {boundedBytes,originalMailAttachment} from '../_shared/original-mail-attachment.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cors={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store',Vary:'Origin'};
const reply=(status,code=200)=>Response.json({status},{status:code,headers:cors});
export function lumperRequestMessage(job,attachment){
  if(!/^[A-Za-z0-9._-]{1,60}$/.test(job.load_number)||!Number.isSafeInteger(job.amount_cents)||job.amount_cents<=0||
    !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(job.recipient))throw Error('invalid job');
  const amount=(job.amount_cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
  return {message:{subject:'Load #'+job.load_number+' | Revised rate confirmation request | Lumper '+amount,
    toRecipients:[{emailAddress:{address:job.recipient}}],
    body:{contentType:'Text',content:['Hello,','','Our driver paid a lumper fee of '+amount+' on load #'+job.load_number+
      (/^[1-9][0-9]*$/.test(job.delivery_number)?' (delivery '+job.delivery_number+')':'')+'.',
      'Please send a revised rate confirmation including the lumper reimbursement. The receipt is attached.',
      '', 'Thank you,','Narta Express LLC'].join('\n')},
    attachments:[attachment],internetMessageHeaders:[{name:'X-RoadReady-Lumper-Request',value:job.id}]}};
}
export async function handleLumperRateRequest(req,deps){
  if(req.headers.has('origin')&&req.headers.get('origin')!==portal)return reply('denied',403);
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(req.method!=='POST')return reply('invalid',405);
  const auth=req.headers.get('authorization')||'',anon=deps.getEnv('SUPABASE_ANON_KEY');
  if(!/^Bearer [^\s,]{1,8192}$/i.test(auth)||!anon)return reply('denied',401);
  if(!deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')||deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)return reply('unavailable',503);
  let v,actor;
  try{
    v=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,1024)));
    if(!uuid.test(v?.loadId)||!(/^[0-9a-f]{32}-[1-9][0-9]*$/).test(v?.stopKey)||Object.keys(v).length!==2)return reply('invalid',400);
    const identity=await deps.request(project+'/auth/v1/user',{headers:{apikey:anon,Authorization:auth}});
    if(!identity.ok)return reply('denied',403);
    actor=(await identity.json())?.id;if(!uuid.test(actor))return reply('denied',403);
  }catch{return reply('unavailable',503);}
  const call=(name,args)=>rpc(name,args,deps);
  let job;
  try{job=await call('rr_lumper_rate_claim',{p_actor:actor,p_load_id:v.loadId,p_stop_key:v.stopKey});}catch{return reply('unavailable',503);}
  if(job?.status!=='claimed')return reply(['pending','sending','accepted','retry','review','needs_contact','missing','denied'].includes(job?.status)?job.status:'review');
  if(!uuid.test(job.id)||!uuid.test(job.claim)||job.load_id!==v.loadId||!uuid.test(job.document?.id))return reply('review');
  async function finish(status,provider=null){
    try{if(await call('rr_lumper_rate_finish',{p_id:job.id,p_claim:job.claim,p_status:status,p_provider_id:provider}))return reply(status);}catch{}
    return reply('review');
  }
  let message,sender;
  try{
    const attachment=await originalMailAttachment(job.document,job.load_id,job.document.id,2900000,'Lumper receipt',deps);
    message=await automaticBrokerMail(call,lumperRequestMessage(job,attachment),{loadId:job.load_id,jobId:job.id,event:'pod',recipient:job.recipient,label:'Lumper request'},deps);
    sender=await nartaSender(call);
  }catch(e){return finish(e?.message==='broker_mail_held'?'review':'retry');}
  let sent;
  try{sent=await submitNartaMail(message,sender,deps.request,'rr-lumper-rate-'+job.id);}catch{return finish('review');}
  if(sent.status===202&&uuid.test(sent.providerMessageId))return finish('accepted',sent.providerMessageId);
  if([401,403,413,429].includes(sent.status))return finish('retry');
  return finish('review');
}
