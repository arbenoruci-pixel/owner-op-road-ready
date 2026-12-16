import {portal,project,rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {currentFreightWeek,freightWeek} from '../../../app/operator/freightWeek.js';
import {buildDriverStatement} from '../../../app/operator/weeklyStatement.js';
import {formatDay,weekStart} from '../../../app/operator/financials.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const headers={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store',Vary:'Origin'};
const result=(status,code=200)=>Response.json({status},{status:code,headers});
const valid=(v,re)=>typeof v==='string'&&re.test(v);
const maxBytes=2*1024*1024;
async function parse(req){
  try{
    const v=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,1536)));
    if(Object.keys(v).sort().join()!=='driverId,email,netCents,operatorId,revision,sourceHash,week'||
       !valid(v.operatorId,uuid)||!valid(v.driverId,uuid)||!valid(v.sourceHash,/^[0-9a-f]{64}$/)||
       !valid(v.email,/^[^\s@,;<>\x00-\x1f]+@[^\s@,;<>\x00-\x1f]+$/)||v.email.length>254||
       !Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.netCents)||
       !valid(v.week,/^20\d\d-\d\d-\d\d$/)||weekStart(v.week)!==v.week)return null;
    return v;
  }catch{return null;}
}
function base64(bytes){
  if(bytes.length>maxBytes)throw Error('File size');
  const parts=[];
  for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
  return btoa(parts.join(''));
}
function message(job,m){
  const period=formatDay(m.weekStart)+' – '+formatDay(m.weekStart>='2026-12-14'?m.statementDate:m.weekEnd)+(m.weekStart>='2026-12-14'?' (Monday noon CT cutoff)':'');
  return {
    subject:'Narta Express | Weekly settlement draft | '+period,
    toRecipients:[{emailAddress:{address:job.email}}],
    body:{contentType:'Text',content:[
      'Hello,','','Attached is your weekly settlement draft for '+period+'.',
      'You can also open the same PDF in MyLoad under Pay.',portal+'/operator','',
      'Please review the amounts and let us know if you have any questions.',
      'This draft does not confirm a payment.','','Narta Express LLC',
    ].join('\n')},
    attachments:[{'@odata.type':'#microsoft.graph.fileAttachment',name:'Settlement-'+m.weekStart+'.pdf',
      contentType:'application/pdf',contentBytes:job.pdf}],
  };
}

export async function handleWeeklyDelivery(req,deps){
  if(req.headers.has('origin')&&req.headers.get('origin')!==portal)return result('denied',403);
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return result('invalid',405);
  const auth=req.headers.get('authorization')||'';
  if(!/^Bearer [^\s,]{1,8192}$/i.test(auth))return result('denied',401);
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''))return result('invalid',415);
  const v=await parse(req);
  if(!v)return result('invalid',400);
  const anon=deps.getEnv('SUPABASE_ANON_KEY');
  if(!anon||!deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')||deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)
    return result('unavailable',503);
  const userHeaders={apikey:anon,Authorization:auth,'Content-Type':'application/json'};
  const call=(name,body)=>rpc(name,body,deps);
  let job,m;
  try{
    const identity=await deps.request(project+'/auth/v1/user',{headers:userHeaders});
    if(!identity.ok||(await identity.json())?.id!==owner)return result('denied',403);
    // Rebuild from the owner's fresh authorized snapshot. Neither arbitrary
    // attachments nor the email recipient can be supplied by a browser.
    const read=await deps.request(project+'/rest/v1/rpc/rr_company_freight_week',{
      headers:userHeaders,method:'POST',body:JSON.stringify({p_operator_id:v.operatorId,p_week:v.week})});
    if(!read.ok)return result('unavailable',503);
    const raw=await read.json();
    if(!raw?.eligible||raw.status!=='draft'||raw.operator_id!==v.operatorId||raw.week_start!==v.week||
      raw.source_hash!==v.sourceHash||raw.saved_hash!==v.sourceHash||raw.revision!==v.revision)return result('stale');
    m=freightWeek(raw);
    const monday=currentFreightWeek(deps.now?.()||new Date());
    if(m.blockers.length||m.netCents!==v.netCents||!m.lines.length||v.week>monday)return result('stale');
    const pdf=await buildDriverStatement(m,v.week===monday);
    const args={p_operator_id:v.operatorId,p_week:v.week,
      p_revision:v.revision,p_source_hash:v.sourceHash,p_driver_id:v.driverId,p_email:v.email,
      p_pdf:base64(new Uint8Array(await pdf.arrayBuffer())),p_net_cents:m.netCents};
    const ticket=await call('rr_company_week_seal',{...args,p_actor:owner});
    if(!valid(ticket,uuid))return result('denied');
    const claim=await deps.request(project+'/rest/v1/rpc/rr_company_week_claim',{
      headers:userHeaders,method:'POST',body:JSON.stringify({...args,p_ticket:ticket})});
    if(!claim.ok)return result('unavailable',503);
    job=await claim.json();
  }catch{return result('unavailable',503);}
  if(job?.status!=='claimed')return result(['accepted','review','sending','denied','stale','retry'].includes(job?.status)?job.status:'unavailable');
  if(!valid(job.claim_id,uuid)||job.operator_id!==v.operatorId||job.week_start!==v.week||job.revision!==v.revision||
    job.driver_id!==v.driverId||job.email!==v.email||job.net_cents!==m.netCents||!valid(job.document_id,uuid)||
    typeof job.pdf!=='string'||job.pdf.length>Math.ceil(maxBytes/3)*4||!job.pdf.startsWith('JVBERi0'))return result('review');
  async function finish(status){
    try{if(await call('rr_company_week_finish',{p_claim_id:job.claim_id,p_status:status})===true)return result(status);}
    catch{/* Never resend when Outlook could already have accepted the message. */}
    return result('review');
  }
  let sender;
  try{sender=await nartaSender(call);}catch{return finish('retry');}
  let response;
  try{
    response=await submitNartaMail({message:message(job,m)},sender,deps.request,'rr-settlement-'+job.claim_id);
  }catch{return finish('review');}
  if(response.status===202)return finish('accepted');
  return finish([400,401,403,413,429].includes(response.status)?'retry':'review');
}
