import {refreshBrokerThread} from './broker-thread-route.js';
import {portal} from './operator-outlook.js';
import {boundedBytes} from './original-mail-attachment.js';

const digest = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxBytes = 4 * 1024 * 1024;
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function base64(bytes) {
  // Multiples of three leave padding only on the final piece.
  const parts = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

async function extract(file, intake, request) {
  if (typeof file.sha256 !== 'string' || !digest.test(file.sha256) || !Number.isSafeInteger(file.size) ||
      file.size < 1 || file.size > maxBytes) return {error:'rate_review_candidate'};
  let original;
  try {
    // The Outlook adapter validates the locator, size, PDF trailer and SHA-256.
    original = await intake.read(file);
  } catch (e) {
    return {error:['invalid_mail_identity','rate_mail_changed','rate_mail_invalid_pdf','rate_mail_size'].includes(e?.message)
      ? 'rate_review_original' : 'retry_attachment'};
  }
  const {bytes,hash} = original;
  if (hash !== file.sha256 || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > file.size)
    return {error:'rate_review_original'};

  let response;
  try {
    response = await request(portal + '/api/rate-mail-ai', {
      method:'POST', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(50000),
      headers:{'Content-Type':'application/pdf','x-rate-ticket':file.ticket,'x-rate-sha256':hash},
      body:bytes
    });
  } catch {
    return {error:'retry_transport'};
  }
  if (response.status !== 200 && response.status !== 422) {
    await response.body?.cancel().catch(()=>{});
    const error = {403:'retry_authorization',429:'retry_budget',503:'retry_service',502:'rate_review_provider'}[response.status];
    return {error:error || 'rate_review_request'};
  }
  let result;
  try {
    result = JSON.parse(new TextDecoder().decode(await boundedBytes(response.body, 65536)));
  } catch {
    return {error:'rate_review_response'};
  }
  if (response.status === 422) {
    return {error:typeof result?.error === 'string' && /^rate_review_[a-z0-9_]{1,40}$/.test(result.error)
      ? result.error : 'rate_review_document'};
  }
  if (!record(result) || result.sha256 !== hash || typeof result.loadNumber !== 'string' ||
      !result.loadNumber.trim() || typeof result.broker !== 'string' || !result.broker.trim() ||
      !record(result.fields) || !Array.isArray(result.fields.steps) || !result.fields.steps.length)
    return {error:'rate_review_response'};
  return {result,encoded:base64(bytes)};
}

// Only the scheduled, authenticated Broker Watch lease can claim an original.
// Queue state and idempotency belong to Postgres. Never replay a request inline.
export async function runAutoRateImport({call,lease,intake,request,adapter}) {
  const file = await call('rr_rate_auto_claim',{p_lease:lease});
  if (file === null) return;
  if (!record(file) || typeof file.id !== 'string' || !uuid.test(file.id) ||
      typeof file.ticket !== 'string' || !digest.test(file.ticket))
    throw Error('rate_auto_claim');
  const {result=null,encoded=null,error=null} = await extract(file,intake,request);
  // The PDF reader can miss a team visible only in Outlook. Resolve against the
  // exact original used for this claim. No guessed contact, no load-number search.
  if(result&&!result.brokerEmail&&adapter?.originalContact){
    const verified=await adapter.originalContact(file,result.loadNumber).catch(()=>'');
    if(verified){
      result.brokerEmail=verified;
      const steps=result.fields.steps;
      const contact=steps.find(s=>s.title==='Broker contact');
      if(contact){contact.brokerEmail=verified;contact.detail=[verified,result.brokerPhone].filter(Boolean).join(' · ');}
      else steps.push({title:'Broker contact',detail:verified,brokerEmail:verified});
    }
  }
  const saved = await call('rr_rate_auto_result',{
    p_lease:lease,p_id:file.id,p_ticket:file.ticket,p_result:result,p_base64:encoded,p_error:error
  });
  if (saved !== true) throw Error('rate_auto_record');
  // A successful intake can also mean 'needs review'. Resolve only after the
  // exact original is linked to an assigned load by the current owner.
  if(result&&adapter?.booking)try{
    const ctx=await call('rr_broker_imported_context',{p_lease:lease,p_file:file.id});
    if(ctx?.loadId&&ctx.brokerEmail)await refreshBrokerThread(call,adapter,ctx);
  }catch{/* Broker Watch and every new send resolve again. */}
}
