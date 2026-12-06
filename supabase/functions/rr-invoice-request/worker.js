import {officeAccessToken, portal, project, rpc} from '../_shared/operator-outlook.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';

const office = 'nartaexpress@hotmail.com';
const carrierId = 'adfe5868-3256-4fc4-80a3-27acb7c77404';
const sendMail = 'https://graph.microsoft.com/v1.0/me/sendMail';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cors = {
  'Access-Control-Allow-Origin':portal, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
  'Cache-Control':'no-store', 'Vary':'Origin',
};

function reply(status, body = {}) {
  return Response.json(body, {status,headers:cors});
}

function field(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,200);
}

async function readLoad(req) {
  try {
    const input = JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,512)));
    if (typeof input?.loadId === 'string' && uuid.test(input.loadId) && Object.keys(input).length === 1) {
      return input.loadId.toLowerCase();
    }
  } catch { /* Reject malformed and oversized requests. */ }
  return null;
}

export async function handleInvoiceRequest(req, deps) {
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== portal) return reply(403);
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return reply(405);
  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer [^\s,]{1,8192}$/i.test(auth)) return reply(401);
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) return reply(415);
  const loadId = await readLoad(req);
  if (!loadId) return reply(400);
  const anon = deps.getEnv('SUPABASE_ANON_KEY');
  if (!anon || !deps.getEnv('SUPABASE_SERVICE_ROLE_KEY') || deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'') !== project) {
    return reply(503);
  }
  return requestInvoice(loadId,auth,anon,deps);
}

function notification(job) {
  const load = field(job.load_number) || job.load_id;
  const link = new URL('/operator',portal);
  link.searchParams.set('company','1');
  link.searchParams.set('invoiceLoad',job.load_id);
  const amount = Number.isSafeInteger(job.gross_cents) && job.gross_cents > 0
    ? (job.gross_cents / 100).toLocaleString('en-US',{style:'currency',currency:'USD'}) : null;
  return {
    subject:'[MyLoad] Invoice requested | Load #'+load,
    toRecipients:[{emailAddress:{address:office}}],
    body:{contentType:'Text',content:[
      'Please prepare the invoice and check the rate confirmation and signed PODs for FirstLine.',
      'This is an internal request. No invoice or documents have been sent to the factor by this request.',
      '', 'Load: #'+load, 'Broker: '+(field(job.broker) || 'Not listed'), 'Driver: '+(field(job.driver) || 'Not listed'),
      ...(amount ? ['Gross: '+amount] : []),
      'Pickup: '+(field(job.pickup_address) || 'Not listed'), 'Delivery: '+(field(job.delivery_address) || 'Not listed'),
      'PODs: '+job.pod_count,
      '',job.has_draft ? 'Review the load and invoice draft in Company Control' : 'Review the load in Company Control',link.href,
      '', 'Reference: RR-INVOICE-'+job.load_id,
    ].join('\n')},
  };
}

const codes = {accepted:200,sending:202,denied:403,ineligible:409,invoiced:409,review:409,retry:503};
const result = status => reply(codes[status],{status});

async function requestInvoice(loadId, auth, anon, deps) {
  const call = (name,body) => rpc(name,body,deps);
  let job;
  try {
    // Derive the actor from Supabase Auth. Only the service may claim a request for that actor.
    const identity = await deps.request(project+'/auth/v1/user',{headers:{apikey:anon,Authorization:auth}});
    if (!identity.ok) return reply([401,403].includes(identity.status) ? 401 : 503);
    const actor = (await identity.json())?.id;
    if (typeof actor !== 'string' || !uuid.test(actor)) return reply(401);
    job = await call('rr_company_invoice_claim',{p_load_id:loadId,p_actor:actor});
  } catch { return reply(503); }

  if (job?.status !== 'claimed') {
    return typeof job?.status === 'string' && Object.hasOwn(codes,job.status) ? result(job.status) : reply(503);
  }
  if (typeof job.claim_id !== 'string' || !uuid.test(job.claim_id) || job.carrier_user_id !== carrierId ||
      job.load_id !== loadId || !Number.isSafeInteger(job.pod_count) || job.pod_count < 0 ||
      typeof job.has_draft !== 'boolean') return result('review');

  async function finish(status) {
    try {
      const saved = await call('rr_company_invoice_finish',{p_load_id:loadId,p_claim_id:job.claim_id,p_status:status});
      if (saved === true) return result(status);
    } catch { /* The claim remains locked if the acknowledgement was lost. */ }
    return result('review');
  }

  let token;
  try { token = await officeAccessToken(call,deps); }
  catch { return finish('retry'); }
  let sent;
  try {
    sent = await deps.request(sendMail,{
      method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({message:notification(job),saveToSentItems:true}),
    });
  } catch { return finish('review'); }
  if (sent.status === 202) return finish('accepted');
  if ([401,403,429].includes(sent.status)) return finish('retry');
  return finish('review');
}
