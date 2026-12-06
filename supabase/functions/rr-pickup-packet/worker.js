import {officeAccessToken, portal, project, rpc} from '../_shared/operator-outlook.js';
import {boundedBytes, originalMailAttachment} from '../_shared/original-mail-attachment.js';
import {pickupPacketMessage, pickupOffice, pickupMailMaxBytes, pickupMailMaxFiles} from './message.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const stopKey = /^[0-9a-f]{32}-[1-9][0-9]*$/;
const email = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const validEmail = value => typeof value === 'string' && value.length <= 254 && email.test(value);
const cors = {'Access-Control-Allow-Origin':portal, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info', 'Cache-Control':'no-store'};
const reply = (data,status=200) => Response.json(data,{status,headers:cors});
const checkStatus = () => reply({status:'review',reason:'Check Sent Items with dispatch before trying again.'},503);
const sizeHint = 'Choose smaller scans or fewer photos. The email can include up to 2.9 MB.';
const contact = address => [{emailAddress:{address}}];

function validRequest(input) {
  return input && typeof input.loadId === 'string' && uuid.test(input.loadId) &&
    typeof input.stopKey === 'string' && stopKey.test(input.stopKey) &&
    typeof input.loadNumber === 'string' && input.loadNumber.trim() && typeof input.awaitBrokerOk === 'boolean' &&
    validEmail(input.recipient) && validEmail(input.cc) &&
    input.recipient.toLowerCase() !== input.cc.toLowerCase() && input.recipient.toLowerCase() !== pickupOffice &&
    Array.isArray(input.documentIds) && input.documentIds.length > 0 && input.documentIds.length <= pickupMailMaxFiles &&
    input.documentIds.every(id => typeof id === 'string' && uuid.test(id)) &&
    new Set(input.documentIds).size === input.documentIds.length;
}

const extensions = {'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
async function checkedAttachment(file,loadId,label,deps) {
  if (!Object.hasOwn(extensions,file.mime)) throw Error('Invalid attachment type');
  if (file.backend !== 'database') {
    return originalMailAttachment({...file,name:label},loadId,file.id,pickupMailMaxBytes,label,deps);
  }
  if (typeof file.bytes !== 'string' || file.bytes.length !== 4 * Math.ceil(file.size/3)) throw Error('Incomplete original');
  // Avoid materializing an array of millions of JS strings on memory-limited Edge workers.
  const raw = atob(file.bytes);
  if (raw.length !== file.size) throw Error('Invalid original size');
  const decoded = new Uint8Array(raw.length);
  for (let i=0; i<raw.length; i++) decoded[i] = raw.charCodeAt(i);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',decoded));
  if (Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('') !== file.sha256) throw Error('Original changed');
  return {'@odata.type':'#microsoft.graph.fileAttachment',name:label+'.'+extensions[file.mime],
    contentType:file.mime,contentBytes:file.bytes};
}

async function packet(job,input,deps) {
  const ids = new Set(input.documentIds);
  const files = job.files;
  if (!Array.isArray(files) || files.length !== ids.size ||
      !files.every(f => f && ids.delete(f.id) && ['bol','cargo','seal'].includes(f.kind) &&
        Number.isSafeInteger(f.size) && f.size > 0) || !files.some(f => f.kind === 'bol')) {
    throw Error('Pickup documents changed');
  }
  const byId = new Map(files.map(f => [f.id,f]));
  const seen = new Set();
  const attachments = [];
  let total = 0;
  // Honor the reviewed order within each category. Do not attach two copies of identical bytes.
  const kinds = ['bol','cargo','seal'];
  const ordered = input.documentIds.map(id => byId.get(id)).sort((a,b) => kinds.indexOf(a.kind)-kinds.indexOf(b.kind));
  const counts = {bol:0,cargo:0,seal:0};
  for (const file of ordered) {
    if (seen.has(file.sha256)) continue;
    seen.add(file.sha256);
    total += file.size;
    if (total > pickupMailMaxBytes) return null;
    const label = {bol:'BOL',cargo:'Cargo',seal:'Seal'}[file.kind] + '-' + (++counts[file.kind]);
    // Name by role. Never disclose local camera paths or unrelated original filenames to the broker.
    attachments.push(await checkedAttachment(file,input.loadId,label,deps));
  }
  const {subject,body} = pickupPacketMessage(job.loadNumber,job.awaitBrokerOk);
  const mail = JSON.stringify({message:{
    subject,body:{contentType:'Text',content:body},
    toRecipients:contact(job.recipient), ccRecipients:contact(job.cc),
    ...(job.cc.toLowerCase() !== pickupOffice && {bccRecipients:contact(pickupOffice)}),
    attachments,internetMessageHeaders:[{name:'X-RoadReady-Pickup-Reference',value:job.jobId}],
  },saveToSentItems:true});
  // Graph applies the write limit to the entire base64-encoded JSON request.
  return new TextEncoder().encode(mail).length <= 4_000_000 ? mail : null;
}

export async function handlePickupPacket(req,deps) {
  const origin = req.headers.get('origin');
  if (origin && origin !== portal) return reply({},403);
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return reply({},405);
  const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!key || deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'') !== project) return reply({},503);
  const auth = req.headers.get('authorization');
  if (!auth || !/^Bearer [^\s,]+$/.test(auth)) return reply({},401);
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,4096)));
    if (!validRequest(input)) throw Error();
  } catch {return reply({error:'Review the pickup documents, broker and driver.'},400);}

  const call = (name,args) => rpc(name,args,deps);
  let actor;
  try {
    const who = await deps.request(project+'/auth/v1/user',{headers:{apikey:key,Authorization:auth}});
    if (!who.ok) return reply({},[401,403].includes(who.status) ? 401 : 503);
    actor = (await who.json()).id;
    if (typeof actor !== 'string' || !uuid.test(actor)) return reply({},401);
  } catch {return reply({},503);}
  let job;
  try {
    job = await call('rr_claim_pickup_mail',{p_actor:actor,p_load_id:input.loadId,p_stop_key:input.stopKey,
      p_document_ids:input.documentIds,p_recipient:input.recipient,p_cc:input.cc});
  } catch {return reply({error:'Refresh the pickup and check the selected documents and contacts.'},409);}
  if (!job || !['preparing','sending','accepted','review','retry','unavailable'].includes(job.status)) {
    return reply({error:'Refresh the pickup to check email status.'},409);
  }
  // Only the service RPC may choose the recipients. The browser supplies a stale-review check.
  if (job.status === 'unavailable') return reply({status:'unavailable',reason:job.reason});
  if (job.recipient !== input.recipient || job.cc !== input.cc) return reply({error:'Review the broker and driver again.'},409);
  const result = (status,reason) => reply({status,recipient:job.recipient,cc:job.cc,loadNumber:job.loadNumber,
    awaitBrokerOk:job.awaitBrokerOk,documentIds:job.documentIds,count:job.count,sentAt:job.sentAt,
    source:job.source || 'app',reason});
  if (job.status !== 'preparing' || !job.claim) return result(job.status,job.reason);
  if (!uuid.test(job.jobId) || !uuid.test(job.claim)) return checkStatus();

  const mark = status => call('rr_advance_pickup_mail',{p_job:job.jobId,p_claim:job.claim,p_status:status});
  async function record(status,reason) {
    try {if (await mark(status) === true) return result(status,reason);}
    catch { /* Never replay a provider call on an uncertain receipt. */ }
    return checkStatus();
  }
  if (job.loadNumber !== input.loadNumber || job.awaitBrokerOk !== input.awaitBrokerOk) {
    return record('retry','Pickup details changed. Review the new email before sending.');
  }
  let mail,token;
  try {mail = await packet(job,input,deps);}
  catch {return record('retry','Check the selected pickup documents. Nothing was sent.');}
  if (!mail) return record('retry',sizeHint);
  try {token = await officeAccessToken(call,deps);}
  catch {return record('retry','The office mailbox is unavailable. Nothing was sent.');}
  try {
    if (await mark('sending') !== true) return reply({error:'Refresh and review the pickup again.'},409);
  } catch {return checkStatus();}

  let sent;
  try {
    sent = await deps.request('https://graph.microsoft.com/v1.0/me/sendMail',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:mail,
    });
  } catch {return record('review');}
  if (sent.status === 202) {
    job.sentAt = new Date().toISOString();
    return record('accepted');
  }
  if (sent.status === 413) return record('retry',sizeHint);
  if ([400,401,403,429].includes(sent.status)) return record('retry','Outlook rejected the message. Check the email and try again.');
  return record('review');
}
