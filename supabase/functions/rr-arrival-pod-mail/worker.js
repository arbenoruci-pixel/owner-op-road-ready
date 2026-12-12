import {officeAccessToken,officeDraftAccessToken,portal,project,rpc} from '../_shared/operator-outlook.js';
import {outgoingMailMode,createVerifiedOfficeDraft} from '../_shared/operator-mail-delivery.js';
import {resendEnabled,submitResendGraphPacket} from '../_shared/resend-transport.js';
import {boundedBytes, originalMailAttachment} from '../_shared/original-mail-attachment.js';
import {documentReviewMessage} from '../_shared/document-review-message.js';
import {arrivalBodyWithPods, arrivalMessage} from '../_shared/arrival-message.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stopKey = /^[0-9a-f]{32}-[1-9][0-9]*$/;
const email = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const maxRaw = 3 * 1024 * 1024;
const graphLimit = 4 * 1024 * 1024;
const cors = {'Access-Control-Allow-Origin':portal, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info', 'Cache-Control':'no-store'};
const knownStates = new Set(['ready','accepted','sending','preparing','retry','review','unavailable','attachment_limit']);

function reply(value, status = 200) {
  return Response.json(value, {status,headers:cors});
}

function validInput(input) {
  return input && uuid.test(input.loadId) && stopKey.test(input.stopKey) &&
    (input.statusOnly === undefined || typeof input.statusOnly === 'boolean') &&
    typeof input.recipient === 'string' && input.recipient.length <= 254 && email.test(input.recipient) &&
    (input.purpose === undefined || input.purpose === 'arrival' || input.purpose === 'delivery_review') &&
    (input.purpose === 'delivery_review' ? typeof input.statusOnly === 'boolean' :
      typeof input.arrivedAt === 'string' && input.arrivedAt.length <= 48 && Number.isFinite(Date.parse(input.arrivedAt))) &&
    Array.isArray(input.documentIds) && input.documentIds.length > 0 &&
    input.documentIds.every(id => typeof id === 'string' && uuid.test(id)) &&
    new Set(input.documentIds).size === input.documentIds.length;
}

async function mailBody(job, input, deps) {
  const docs = job.documents;
  const ids = new Set(input.documentIds);
  if (!Array.isArray(docs) || docs.length !== ids.size || !docs.every(doc => doc && ids.delete(doc.id)) ||
      docs.some(doc => !Number.isSafeInteger(doc.size) || doc.size < 1 || !/^Delivery [1-9][0-9]*$/.test(doc.stopLabel))) throw Error('Original set changed');
  if (docs.reduce((sum,doc) => sum + doc.size,0) > maxRaw) return null;
  const review = input.purpose === 'delivery_review';
  if (review && (job.purpose !== 'delivery_review' || job.stop?.kind !== 'delivery' ||
      docs.some(doc => doc.stopKey !== input.stopKey))) throw Error('Delivery originals changed');
  if (typeof job.loadNumber !== 'string' || !job.stop || !['delivery','pickup'].includes(job.stop.kind) ||
      typeof job.label !== 'string' || !job.label || (!review && Date.parse(job.arrivedAt) !== Date.parse(input.arrivedAt))) {
    throw Error('Arrival changed');
  }
  const attachments = [];
  for (const doc of docs) {
    attachments.push(await originalMailAttachment(doc,input.loadId,doc.id,maxRaw,'POD',deps));
  }
  const {subject,body} = review
    ? documentReviewMessage('pod',job.loadNumber,job.label)
    : arrivalMessage(job.loadNumber,job.stop,job.label,job.arrivedAt);
  const json = JSON.stringify({message:{subject,body:{contentType:'Text',content:review ? body : arrivalBodyWithPods(body,docs)},
    toRecipients:[{emailAddress:{address:job.recipient}}],attachments,
    internetMessageHeaders:[{name:review ? 'X-RoadReady-Delivery-Review-Reference' : 'X-RoadReady-Arrival-Reference',value:job.jobId}],
  },saveToSentItems:true});
  return new TextEncoder().encode(json).length <= graphLimit ? json : null;
}

export async function handleArrivalPodMail(req, deps) {
  const origin = req.headers.get('origin');
  if (origin && origin !== portal) return reply({},403);
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return reply({},405);
  const auth = req.headers.get('authorization');
  if (!auth || !/^Bearer [^\s,]+$/.test(auth)) return reply({},401);
  const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!key || deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'') !== project) return reply({},503);
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,8192)));
    if (!validInput(input)) throw Error('Invalid request');
  } catch {
    return reply({error:'Review the arrival, broker and PODs.'},400);
  }

  const call = (name,args) => rpc(name,args,deps);
  let actor;
  try {
    const identity = await deps.request(project+'/auth/v1/user',{headers:{apikey:key,Authorization:auth}});
    if (!identity.ok) return reply({},[401,403].includes(identity.status) ? 401 : 503);
    actor = (await identity.json()).id;
    if (!uuid.test(actor)) return reply({},401);
  } catch { return reply({},503); }
  if (input.documentIds.length > 16) return reply({status:'attachment_limit',recipient:input.recipient});
  let job;
  try {
    job = await call('rr_claim_arrival_pod_mail',{p_actor:actor,p_load_id:input.loadId,p_stop_key:input.stopKey,
      p_recipient:input.recipient,p_document_ids:input.documentIds,p_arrived_at:input.purpose === 'delivery_review' ? null : input.arrivedAt,
      p_status_only:input.statusOnly === true,...(input.purpose === 'delivery_review' ? {p_purpose:'delivery_review'} : {})});
  } catch {
    return reply({error:'Refresh and verify this arrival, the assigned broker and the selected PODs.'},409);
  }
  if (!job || job.recipient !== input.recipient || !knownStates.has(job.status)) {
    return reply({error:'Review the assigned broker again.'},409);
  }
  const result = (status,extra={}) => reply({status,recipient:job.recipient,...extra});
  if (input.statusOnly || job.status !== 'preparing' || !job.claim) return result(job.status);
  if (!uuid.test(job.claim) || !uuid.test(job.jobId)) return reply({},503);
  const mark = status => call('rr_advance_arrival_pod_mail',{p_job:job.jobId,p_claim:job.claim,p_status:status});
  const checkStatus = () => reply({error:'Check the arrival email status with dispatch before sending again.'},503);
  async function record(status, display = status,extra={}) {
    try { if (await mark(status)) return result(display,extra); } catch { /* This attempt may already be recorded. */ }
    return checkStatus();
  }
  const transport=outgoingMailMode(deps.getEnv('RR_MAIL_MODE'));
  const draftFirst=transport==='drafts',resend=transport==='resend';
  let mail, token;
  try {
    mail = await mailBody(job,input,deps);
    if (!mail) return record('retry','attachment_limit');
  } catch { return record('retry'); }
  if(resend&&!resendEnabled(deps.getEnv))return record('retry','unavailable');
  if(!resend){
    try { token = await (draftFirst?officeDraftAccessToken:officeAccessToken)(call,deps); }
    catch { return record('retry','unavailable'); }
  }
  try {
    if (!await mark('sending')) return reply({error:'Refresh this arrival and its documents before sending.'},409);
  } catch { return checkStatus(); }

  if(draftFirst){
    try {
      const draft=await createVerifiedOfficeDraft(mail,token,deps.request);
      // 'review' means office follow-up is mandatory; Graph draft creation
      // does not authorize a 'sent' or 'accepted' delivery receipt.
      return record('review','review',{draftReady:true,webLink:draft.webLink,
        attachmentCount:draft.attachmentCount,reason:'Unsent Hotmail draft saved. Office must send it.'});
    }catch(error){
      return record(error.message==='draft_provider'?'retry':'review', 'review',
        {reason:'Draft could not be verified. Check Hotmail Drafts before another attempt.'});
    }
  }
  if(resend){
    try{
      const result=await submitResendGraphPacket(mail,{getEnv:deps.getEnv,request:deps.request,
        idempotencyKey:'pod:'+job.jobId});
      const stored=await call('rr_resend_record_submission',{p_kind:'pod',p_job_id:job.jobId,p_part:1,
        p_provider_message_id:result.providerMessageId,p_recipient:job.recipient});
      if(stored!==true)throw Error('submission_receipt_unconfirmed');
      return record('accepted','accepted',
        {provider:result.provider,providerMessageId:result.providerMessageId,deliveryStatus:'submitted'});
    }catch(error){
      return record(error.message==='provider_throttled'||error.message==='provider_rejected'?'retry':'review',
        'review',{reason:'Resend submission is uncertain. Office must review before sending again.'});
    }
  }
  let sent;
  try {
    sent = await deps.request('https://graph.microsoft.com/v1.0/me/sendMail',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:mail,
    });
  } catch { return record('review'); } // The transport may have delivered the message.
  if (sent.status === 202) return record('accepted');
  if (sent.status === 413) return record('retry','attachment_limit');
  if ([401,403,429].includes(sent.status)) return record('retry');
  return record('review');
}
