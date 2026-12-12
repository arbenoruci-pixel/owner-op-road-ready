import {officeAccessToken,officeDraftAccessToken,portal,project,rpc} from '../_shared/operator-outlook.js';
import {outgoingMailMode,createVerifiedOfficeDraft} from '../_shared/operator-mail-delivery.js';
import {resendEnabled,submitResendGraphPacket} from '../_shared/resend-transport.js';

import {documentReviewMessage} from '../_shared/document-review-message.js';
import {boundedBytes, originalMailAttachment} from '../_shared/original-mail-attachment.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stopKey = /^[0-9a-f]{32}-[1-9][0-9]*$/;
const email = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const cap = 2900000;
const cors = {'Access-Control-Allow-Origin':portal, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info', 'Cache-Control':'no-store'};

function response(data, status=200) {
  return Response.json(data, {status, headers:cors});
}

export async function handleBrokerBol(req,deps) {
  if (req.headers.get('origin') && req.headers.get('origin')!==portal) return response({},403);
  if (req.method==='OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method!=='POST') return response({},405);
  const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!key || deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project) return response({},503);
  const auth = req.headers.get('authorization');
  if (!auth || !/^Bearer [^\s,]+$/.test(auth)) return response({},401);
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,1500)));
    if (!uuid.test(input.loadId) || !uuid.test(input.documentId) || !stopKey.test(input.stopKey) ||
        typeof input.recipient!=='string' || !email.test(input.recipient) || input.recipient.length>254) throw Error();
  } catch {return response({error:'Review the pickup BOL and assigned broker.'},400);}
  const call = (name,args) => rpc(name,args,deps);
  let job, actor;
  try {
    const who = await deps.request(project+'/auth/v1/user',{headers:{apikey:key,Authorization:auth}});
    if (!who.ok) return response({},who.status===401||who.status===403?401:503);
    actor = (await who.json()).id;
    if (!uuid.test(actor)) return response({},401);
    job = await call('rr_claim_broker_bol_mail',{p_actor:actor,p_load_id:input.loadId,
      p_stop_key:input.stopKey,p_document_id:input.documentId,p_recipient:input.recipient});
  } catch {return response({error:'Refresh the pickup and verify the assigned broker.'},409);}
  if (job?.recipient!==input.recipient) return response({error:'Review the assigned broker again.'},409);
  if (job.status!=='preparing') return response({status:job.status,recipient:job.recipient});
  const result = (status,extra={})=>response({status,recipient:job.recipient,...extra});
  const mark = status=>call('rr_advance_broker_bol_mail',{p_job:job.jobId,p_claim:job.claim,p_status:status});
  const transport=outgoingMailMode(deps.getEnv('RR_MAIL_MODE'));
  const draftFirst=transport==='drafts',resend=transport==='resend';
  let token, mail;
  try {
    const load = String(job.loadNumber || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,120) || input.loadId;
    if (!uuid.test(job.jobId) || !uuid.test(job.claim)) throw Error('Invalid original');
    const file = await originalMailAttachment(job,input.loadId,input.documentId,cap,'BOL',deps);
    const {subject,body} = documentReviewMessage('bol',load);
    mail = JSON.stringify({message:{
      subject,body:{contentType:'Text',content:body},
      toRecipients:[{emailAddress:{address:job.recipient}}], attachments:[file],
      internetMessageHeaders:[{name:'X-RoadReady-BOL-Reference',value:job.jobId}],
    },saveToSentItems:true});
    if(!resend)token = await (draftFirst?officeDraftAccessToken:officeAccessToken)(call,deps);
    else if(!resendEnabled(deps.getEnv))throw Error('resend_not_configured');
  } catch {
    try {await mark('retry');} catch {return response({error:'Refresh to check the send status.'},503);}
    return result('retry');
  }
  try {
    if (!await mark('sending')) return response({error:'Refresh and review the pickup and recipient again.'},409);
  } catch {return response({error:'Refresh to check the send status.'},503);}
  if(draftFirst){
    let saved;
    try{saved=await createVerifiedOfficeDraft(mail,token,deps.request);}
    catch(error){
      try{await mark(error.message==='draft_provider'?'retry':'review');}
      catch{return response({error:'Check Hotmail Drafts before another attempt.'},503);}
      return result(error.message==='draft_provider'?'retry':'review',
        {reason:'Draft status uncertain. Check Hotmail Drafts; no broker email was sent.'});
    }
    try{if(await mark('review'))return result('review',
      {draftReady:true,webLink:saved.webLink,reason:'Broker BOL saved as an unsent Hotmail draft. Office must send it.'});}
    catch{/* Hold this claim for manual reconciliation. */}
    return response({error:'Hotmail draft exists; check before trying again.'},503);
  }
  if(resend){
    let status='review',extra={};
    try{
      const result=await submitResendGraphPacket(mail,{getEnv:deps.getEnv,request:deps.request,
        idempotencyKey:'bol:'+job.jobId});
      const stored=await call('rr_resend_record_submission',{p_kind:'bol',p_job_id:job.jobId,p_part:1,
        p_provider_message_id:result.providerMessageId,p_recipient:job.recipient});
      if(stored!==true)throw Error('submission_receipt_unconfirmed');
      status='accepted';
      extra={provider:result.provider,providerMessageId:result.providerMessageId,deliveryStatus:'submitted'};
    }catch(error){status=['provider_rejected','provider_throttled'].includes(error.message)?'retry':'review';}
    try{if(await mark(status))return result(status,extra);}
    catch{/* Uncertain provider receipt: never auto-repeat this call. */}
    return response({error:'Check Narta office mail status before retrying.'},503);
  }
  let status='review';
  try {
    const sent = await deps.request('https://graph.microsoft.com/v1.0/me/sendMail',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:mail,
    });
    if (sent.status===202) status='accepted';
    else if ([401,403,429].includes(sent.status)) status='retry'; // Graph explicitly rejected this attempt.
  } catch { /* The request may have reached Microsoft. Never automatically resend. */ }
  try {
    if (await mark(status)) return result(status);
  } catch { /* Persisted sending will surface as review when the short lease expires. */ }
  return response({error:'Refresh to check the send status with dispatch.'},503);
}
