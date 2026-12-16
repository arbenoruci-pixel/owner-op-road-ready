import {project, rpc} from '../_shared/operator-outlook.js';
import {officeFuelAccessToken} from '../_shared/office-fuel-outlook.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {retryAfterSeconds} from '../_shared/mail-request.js';
import {parseMudflapReceipt} from './mudflap-receipt.js';

const graph = 'https://graph.microsoft.com/v1.0/me';
const mailbox = 'nartaexpress@hotmail.com';
const vendor = 'support@mudflapinc.com';
const sourcePrefix = 'outlook:' + mailbox + ':';
const pdfLimit = 2 * 1024 * 1024;
const textDecoder = new TextDecoder();
const address = value => value?.emailAddress?.address?.trim().toLowerCase();
const subjectCandidate = /^Your Mudflap (?:receipt|refund|credit|correction)\b/i;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const messageFields = 'id,from,sender,toRecipients,isDraft,subject,receivedDateTime,internetMessageId,internetMessageHeaders,body,hasAttachments,changeKey';

class ReceiptReview extends Error {}

function readStage(url) {
  const target = new URL(url);
  if (target.hostname === 'login.microsoftonline.com') return 'token_refresh';
  if (target.pathname === '/v1.0/me') return 'mailbox_identity';
  if (target.pathname.endsWith('/$value')) return 'receipt_download';
  if (target.pathname.endsWith('/attachments')) return 'attachment_list';
  if (target.pathname.endsWith('/messages')) return 'mail_list';
  if (target.searchParams.get('$select') === 'id,changeKey,isDraft') return 'message_verify';
  return 'receipt_message';
}

function diagnostic(stage, error) {
  if (error instanceof ReceiptReview) return error;
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return Error(stage + '_timeout');
  if (error instanceof TypeError) return Error(stage + '_network');
  if (error instanceof SyntaxError) return Error(stage + '_invalid_json');
  // Only locally generated status codes are persisted. Never save provider payloads.
  if (/^[a-z][a-z0-9_]{0,60}$/.test(error?.message || '')) return error;
  return Error(stage + '_error');
}

function providerId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/_=-]{1,1536}$/.test(value)) throw Error('provider_id');
  return encodeURIComponent(value);
}

function candidate(message) {
  return message?.isDraft === false && address(message.from) === vendor && subjectCandidate.test(message.subject || '');
}

function messagesUrl(start, end) {
  const url = new URL(graph + '/messages');
  url.searchParams.set('$filter', "from/emailAddress/address eq '" + vendor + "' and receivedDateTime ge " + start + ' and receivedDateTime lt ' + end);
  url.searchParams.set('$select', 'id,from,isDraft,subject,receivedDateTime');
  url.searchParams.set('$top', '40');
  return url;
}

async function graphGet(url, token, deps) {
  const headers = {Authorization: 'Bearer ' + token, Prefer: 'IdType="ImmutableId"'};
  for (let attempt = 0; ; attempt++) {
    let response;
    try {response = await deps.request(url.toString(), {headers, redirect:'error'});}
    catch (error) {throw diagnostic(readStage(url), error);}
    if (response.ok) return response;
    const delay = retryAfterSeconds(response) ?? 1;
    const transient = [429, 502, 503, 504].includes(response.status);
    await response.body?.cancel();
    if (transient && attempt < 1 && delay <= 2) {
      await (deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(delay * 1000);
      continue;
    }
    if (response.status === 404) throw new ReceiptReview('source_not_found');
    if (response.status === 429) throw Error('graph_throttled');
    if ([401,403].includes(response.status)) throw Error('graph_access');
    throw Error('graph_unavailable');
  }
}

async function graphJson(url, token, deps) {
  try {
    const response = await graphGet(url, token, deps);
    return JSON.parse(textDecoder.decode(await boundedBytes(response.body, 2 * 1024 * 1024)));
  } catch (error) {throw diagnostic(readStage(url),error);}
}

// Graph sometimes canonicalizes /me to /users/... in continuation URLs. Keep the
// original authorized mailbox/collection path and preserve the full query unchanged.
async function* pages(collection, token, deps) {
  const first = new URL(collection);
  let url = first;
  const seen = new Set();
  while (url) {
    if (seen.size >= 100 || seen.has(url.href)) throw Error('graph_pagination');
    seen.add(url.href);
    const page = await graphJson(url, token, deps);
    if (!Array.isArray(page.value)) throw Error('graph_response');
    yield* page.value;
    const continuation = page['@odata.nextLink'];
    if (!continuation) break;
    const next = new URL(continuation);
    const normalizedPath = next.pathname.replace(/^\/v1\.0\/users(?:\/[^/]+|\('[^/]*'\))\//, '/v1.0/me/');
    if (next.origin !== first.origin || next.username || next.password || next.hash ||
        normalizedPath !== first.pathname || !next.search) throw Error('graph_pagination');
    url = new URL(first.pathname + next.search, first.origin);
  }
}

function hasAuthenticationFailure(message) {
  // Use the first receiver-added result. Forwarded, failed or unauthenticated
  // vendor mail cannot create an expense under another driver's identity.
  const value = message.internetMessageHeaders?.find(h => h.name?.toLowerCase() === 'authentication-results')?.value || '';
  return !/\bdmarc=pass\b[^;]*?\bheader\.from=mudflapinc\.com(?=[;\s]|$)/i.test(value);
}

function checkPdf(bytes) {
  if (bytes.length < 32 || !/^%PDF-\d\.\d/.test(textDecoder.decode(bytes.subarray(0, 12)))) throw new ReceiptReview('invalid_receipt_pdf');
  const trailer = textDecoder.decode(bytes.subarray(Math.max(0, bytes.length - 1024)));
  const match = /startxref\s+(\d+)\s+%%EOF[\t\n\r\f ]*$/.exec(trailer);
  const xref = match && Number(match[1]);
  if (!match || !Number.isSafeInteger(xref) || xref <= 0 || xref >= bytes.length ||
      !/^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(textDecoder.decode(bytes.subarray(xref, xref + 48)))) {
    throw new ReceiptReview('incomplete_receipt_pdf');
  }
}

function base64(bytes) {
  const parts = [];
  for (let i=0; i<bytes.length; i+=32768) parts.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
  return btoa(parts.join(''));
}

async function original(message, path, token, deps) {
  let pdf;
  let nonInline = false;
  const list = path + '/attachments?$select=id,name,contentType,isInline,size&$top=20';
  for await (const file of pages(list, token, deps)) {
    if (file.isInline === true) continue;
    nonInline = true;
    if (!/\.pdf$/i.test(file.name || '') && file.contentType?.toLowerCase() !== 'application/pdf') continue;
    if (pdf || file['@odata.type'] !== '#microsoft.graph.fileAttachment' || file.isInline !== false ||
        !/^receipt\.pdf$/i.test(file.name || '') || !['application/pdf','application/octet-stream'].includes(file.contentType?.toLowerCase())) {
      throw new ReceiptReview('ambiguous_receipt_pdf');
    }
    pdf = file;
  }
  if (!pdf) {
    if (nonInline || message.hasAttachments !== false || /\b(?:attached (?:pdf|receipt)|receipt (?:is )?attached)\b/i.test(message.body.content))
      throw new ReceiptReview('missing_receipt_pdf');
    const recipients = message.toRecipients.map(address);
    const sourceRef = sourcePrefix + (message.internetMessageId || message.id) + ':body';
    const archive = {format:'roadready-outlook-receipt-v1', source_ref:sourceRef, mailbox,
      message_id:message.id, internet_message_id:message.internetMessageId ?? null, sender:address(message.sender),
      recipients, subject:message.subject, received_at:message.receivedDateTime,
      body:{content_type:message.body.contentType, content:message.body.content}};
    return {sourceRef,fileName:'email-receipt.json',mime:'application/json',bytes:new TextEncoder().encode(JSON.stringify(archive))};
  }
  const response = await graphGet(path + '/attachments/' + providerId(pdf.id) + '/$value', token, deps);
  let bytes;
  try {bytes = await boundedBytes(response.body, pdfLimit);}
  catch (error) {if (error.message === 'Content too large') throw new ReceiptReview('receipt_too_large'); throw diagnostic('receipt_download',error);}
  checkPdf(bytes);
  const length = response.headers.get('content-length');
  if (length !== null && !response.headers.get('content-encoding') && Number(length) !== bytes.length) throw Error('incomplete_download');
  return {sourceRef:sourcePrefix + message.id + ':' + pdf.id, fileName:pdf.name, mime:'application/pdf', bytes};
}

async function processMessage(id, token, lease, call, deps) {
  const path = graph + '/messages/' + providerId(id);
  try {
    const message = await graphJson(path + '?$select=' + messageFields, token, deps);
    if (message.id !== id || !candidate(message) || address(message.sender) !== vendor ||
        !message.toRecipients?.some(recipient => address(recipient) === mailbox)) throw new ReceiptReview('receipt_origin');
    if (hasAuthenticationFailure(message)) throw new ReceiptReview('vendor_authentication');
    let fields;
    try {fields = parseMudflapReceipt(message);}
    catch (error) {throw new ReceiptReview(/^[a-z0-9_]{1,60}$/.test(error.message) ? error.message : 'receipt_fields');}
    const file = await original(message, path, token, deps);
    const final = await graphJson(path+'?$select=id,changeKey,isDraft',token,deps);
    if (final.id !== id || !message.changeKey || final.changeKey !== message.changeKey || final.isDraft !== false) throw Error('message_changed');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', file.bytes));
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2,'0')).join('');
    const amount = (fields.amountCents / 100).toFixed(2);
    const title = ('Mudflap · Truck '+fields.truckNumber+' · '+fields.location+' · $'+amount).slice(0,160);
    const record = await call('rr_office_fuel_record', {p_lease_id:lease, p_receipt:{
      reference:'mudflap:'+fields.transactionId.toLowerCase(),issuedOn:fields.purchaseDate,
      ...(fields.purchasedAt?{purchasedAt:fields.purchasedAt}:{}),driver:fields.purchasedBy,truck:fields.truckNumber,
      amountCents:fields.amountCents,gallons:fields.gallons,defGallons:fields.defGallons,products:fields.products,location:fields.location,paymentMethod:fields.paymentMethod,title,
      sourceRef:file.sourceRef,messageId:id,fileName:file.fileName,mime:file.mime,sha256,byteSize:file.bytes.length,data:base64(file.bytes),
    }});
    if (!['filed','duplicate','review'].includes(record?.status)) throw Error('record_unverified');
  } catch (error) {
    if (!(error instanceof ReceiptReview)) throw error;
    const reviewed = await call('rr_office_fuel_review', {p_lease_id:lease, p_message_id:id,
      p_source_ref:sourcePrefix+id+':message',p_reason:error.message});
    if (reviewed !== true) throw Error('review_unverified');
  }
}

export async function processFuelWindow(job, token, call, deps) {
  const start = Date.parse(job.from_at), end = Date.parse(job.through_at);
  if (!uuid.test(job.lease_id) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      end-start > 32*86400000 || !Array.isArray(job.retry_messages ?? [])) throw Error('window_invalid');
  const processed = new Set();
  async function once(id) {
    if (processed.has(id)) return;
    await processMessage(id, token, job.lease_id, call, deps);
    processed.add(id);
  }
  for (const id of job.retry_messages ?? []) await once(id);
  for await (const row of pages(messagesUrl(new Date(start).toISOString(),new Date(end).toISOString()),token,deps)) {
    const received = Date.parse(row.receivedDateTime);
    if (!Number.isFinite(received) || received < start || received >= end) throw Error('window_mismatch');
    if (candidate(row)) await once(row.id);
  }
  return processed.size;
}

export async function handleFuelImport(req, deps) {
  if (req.method !== 'POST') return new Response(null, {status:405,headers:{Allow:'POST'}});
  if (deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'') !== project || !deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')) return new Response(null,{status:503});
  let ticket;
  try {
    const body = JSON.parse(textDecoder.decode(await boundedBytes(req.body,512)));
    if (!body || Object.keys(body).length !== 1 || !/^[0-9a-f]{64}$/.test(body.ticket || '')) throw Error('ticket');
    ticket = body.ticket;
  } catch {return new Response(null,{status:400});}
  const call = (name, args) => rpc(name, args, deps);
  let lease;
  try {
    const job = await call('rr_office_fuel_claim',{p_ticket:ticket});
    if (!job || !uuid.test(job.lease_id || '')) return new Response(null,{status:403});
    lease = job.lease_id;
    // Leave time for the terminal database write before the cron HTTP timeout (120s).
    // Database calls use their own timeout and remain available when Microsoft is slow.
    const deadline = AbortSignal.timeout(100000);
    const upstream = {...deps,request:async (url,init) => {
      try {return await deps.request(url,{...init, signal:deadline});}
      catch (error) {
        if (deadline.aborted) throw Error('provider_deadline');
        throw diagnostic(readStage(url),error);
      }
    }};
    let token;
    try {token = await officeFuelAccessToken(call,upstream,lease);}
    catch (error) {throw diagnostic('mailbox_connection',error);}
    await processFuelWindow(job, token, call, upstream);
    if (await call('rr_office_fuel_finish',{p_lease_id:lease,p_success:true,p_error:null}) !== true) throw Error('finish_unverified');
    return new Response(null,{status:204});
  } catch (error) {
    // A failed or lost HTTP response leaves the same window eligible for replay.
    const reason = /^[a-z][a-z0-9_]{0,60}$/.test(error.message) ? error.message : 'fuel_import_error';
    if (lease) {
      try {await call('rr_office_fuel_finish',{p_lease_id:lease,p_success:false,p_error:reason});} catch { /* Lease expiry permits another wake. */ }
    }
    return new Response(null,{status:503});
  }
}
