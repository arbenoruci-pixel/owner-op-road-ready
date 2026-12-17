import {portal, project, rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {automaticBrokerMail} from '../_shared/broker-thread-route.js';
import {boundedBytes, originalMailAttachment} from '../_shared/original-mail-attachment.js';
import {documentReviewMessage} from '../_shared/document-review-message.js';
import {arrivalBodyWithPods, arrivalMessage} from '../_shared/arrival-message.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stopKey = /^[0-9a-f]{32}-[1-9][0-9]*$/;
const email = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const maxRaw = 18_000_000;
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
  for (const [index,doc] of docs.entries()) {
    const name='POD-'+(index+1)+'-'+(doc.name||'original');
    attachments.push(await originalMailAttachment({...doc,name},input.loadId,doc.id,maxRaw,'POD',deps));
  }
  let note='';
  if(job.lumper){
    const fee=job.lumper;
    if(!review||fee.stopKey!==input.stopKey||!uuid.test(fee.id)||input.documentIds.includes(fee.id)||
      !Number.isSafeInteger(fee.amountCents)||fee.amountCents<1||fee.amountCents>10000000||
      !['carrier','broker'].includes(fee.payer)||(fee.payer==='carrier'&&!uuid.test(fee.requestId)))throw Error('Invalid receipt');
    if(docs.reduce((n,d)=>n+d.size,0)+fee.size>maxRaw)return null;
    attachments.push(await originalMailAttachment({...fee,name:'Lumper receipt'},input.loadId,fee.id,2900000,'Lumper receipt',deps));
    note=fee.payer==='carrier'
      ? '\n\nOur driver paid $'+(fee.amountCents/100).toFixed(2)+' for the lumper at this delivery. The receipt is attached. Please send a revised rate confirmation including the reimbursement.'
      : '\n\nThe broker-paid lumper receipt is attached for your records.';
  }
  const {subject,body} = review
    ? documentReviewMessage('pod',job.loadNumber,job.label)
    : arrivalMessage(job.loadNumber,job.stop,job.label,job.arrivedAt);
  return {message:{subject,body:{contentType:'Text',content:review ? body+note : arrivalBodyWithPods(body,docs)},
    toRecipients:[{emailAddress:{address:job.recipient}}],attachments,
    internetMessageHeaders:[{name:review ? 'X-RoadReady-Delivery-Review-Reference' : 'X-RoadReady-Arrival-Reference',value:job.jobId}],
  },saveToSentItems:true};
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
  if (input.documentIds.length > (input.purpose==='delivery_review'?29:16)) return reply({status:'attachment_limit',recipient:input.recipient});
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
  const result = status => reply({status,recipient:job.recipient});
  if (input.statusOnly || job.status !== 'preparing' || !job.claim) return result(job.status);
  if (!uuid.test(job.claim) || !uuid.test(job.jobId)) return reply({},503);
  const mark = (status,provider=null) => call('rr_advance_arrival_pod_mail',{p_job:job.jobId,p_claim:job.claim,p_status:status,
    ...(job.packetMode?{p_provider_id:provider}:{})});
  const checkStatus = () => reply({error:'Check the arrival email status with dispatch before sending again.'},503);
  async function record(status, display = status,provider=null) {
    try { if (await mark(status,provider)) return result(display); } catch { /* This attempt may already be recorded. */ }
    return checkStatus();
  }
  let mail, sender;
  try {
    mail = await mailBody(job,input,deps);
    if (!mail) return record('retry','attachment_limit');
  } catch { return record('retry'); }
  // Every message in this endpoint includes POD originals, even the older arrival-with-prior-POD flow.
  try {mail=await automaticBrokerMail(call,mail,{loadId:input.loadId,jobId:job.jobId,event:'pod',recipient:job.recipient},deps);}
  catch {return record('retry','unavailable');}
  try { sender = await nartaSender(call); }
  catch { return record('retry','unavailable'); }
  try {
    if (!await mark('sending')) return reply({error:'Refresh this arrival and its documents before sending.'},409);
  } catch { return checkStatus(); }

  let sent;
  try {
    sent = await submitNartaMail(mail,sender,deps.request,'rr-pod-'+job.jobId);
  } catch { return record('review'); } // The transport may have delivered the message.
  if (sent.status === 202) return record('accepted','accepted',sent.providerMessageId);
  if (sent.status === 413) return record('retry','attachment_limit');
  if ([401,403,429].includes(sent.status)) return record('retry');
  return record('review');
}
