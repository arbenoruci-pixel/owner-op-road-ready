import {officeAccessToken, portal, project, rpc} from '../_shared/operator-outlook.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stopKey = /^[0-9a-f]{32}-[1-9][0-9]*$/;
const email = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const allowedTypes = {
  'application/pdf':'pdf', 'image/jpeg':'jpg', 'image/png':'png',
  'image/webp':'webp', 'image/heic':'heic', 'image/heif':'heif',
};
const cap = 2900000;
const cors = {'Access-Control-Allow-Origin':portal, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info', 'Cache-Control':'no-store'};

function response(data, status=200) {
  return Response.json(data, {status, headers:cors});
}

async function boundedBytes(body, limit) {
  const reader = body?.getReader();
  if (!reader) throw Error('Missing content');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw Error('Content too large');
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {out.set(chunk,offset);offset += chunk.length;}
  return out;
}

async function attachment(job, input, deps) {
  if (!uuid.test(job.jobId) || !uuid.test(job.claim) || !Number.isInteger(job.size) || job.size<1 || job.size>cap
      || !Object.hasOwn(allowedTypes, job.mime) || !/^[0-9a-f]{64}$/.test(job.sha256)) throw Error('Invalid original');
  let bytes, encoded;
  if (job.backend === 'storage') {
    const parts = String(job.path).split('/');
    if (parts.length!==3 || parts.some(p=>!uuid.test(p)) || parts[1]!==input.loadId || parts[2]!==input.documentId) throw Error('Unexpected original path');
    const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
    const raw = await deps.request(project+'/storage/v1/object/authenticated/rr-lease-private/'+job.path,{
      headers:{apikey:key,Authorization:'Bearer '+key},
    });
    if (!raw.ok) throw Error('Original unavailable');
    bytes = await boundedBytes(raw.body,job.size);
    const binary = [];
    for (let i=0;i<bytes.length;i+=32768) binary.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
    encoded = btoa(binary.join(''));
  } else if (job.backend === 'database' && typeof job.bytes==='string' && job.bytes.length===4*Math.ceil(job.size/3)) {
    encoded = job.bytes;
    bytes = Uint8Array.from(atob(encoded), c=>c.charCodeAt(0));
  } else throw Error('Original unavailable');
  if (bytes.length!==job.size) throw Error('Incomplete original');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==job.sha256) throw Error('Original checksum mismatch');
  const stem = String(job.name||'BOL').replace(/\.[^.]+$/,'').replace(/[^\p{Letter}\p{Number} _.-]/gu,'_').slice(0,140).trim() || 'BOL';
  return {'@odata.type':'#microsoft.graph.fileAttachment',name:stem+'.'+allowedTypes[job.mime],contentType:job.mime,contentBytes:encoded};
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
  const result = status=>response({status,recipient:job.recipient});
  const mark = status=>call('rr_advance_broker_bol_mail',{p_job:job.jobId,p_claim:job.claim,p_status:status});
  let token, mail;
  try {
    const load = String(job.loadNumber || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,120) || input.loadId;
    const file = await attachment(job,input,deps);
    mail = JSON.stringify({message:{
      subject:'Bill of lading – load '+load,
      body:{contentType:'Text',content:'Hello,\n\nAttached is the pickup bill of lading for load '+load+'.\n\nThank you,\nNarta Express LLC'},
      toRecipients:[{emailAddress:{address:job.recipient}}], attachments:[file],
      internetMessageHeaders:[{name:'X-RoadReady-BOL-Reference',value:job.jobId}],
    },saveToSentItems:true});
    token = await officeAccessToken(call,deps);
  } catch {
    try {await mark('retry');} catch {return response({error:'Refresh to check the send status.'},503);}
    return result('retry');
  }
  try {
    if (!await mark('sending')) return response({error:'Refresh and review the pickup and recipient again.'},409);
  } catch {return response({error:'Refresh to check the send status.'},503);}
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
