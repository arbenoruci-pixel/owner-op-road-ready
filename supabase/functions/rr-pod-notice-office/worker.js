import {officePodAttachment} from './attachment.js';
import {officeAccessToken,officeDraftAccessToken,portal,project,rpc} from '../_shared/operator-outlook.js';
import {outgoingMailMode,createVerifiedOfficeDraft} from '../_shared/operator-mail-delivery.js';
import {retryAfterSeconds} from '../_shared/mail-request.js';

const office = 'nartaexpress@hotmail.com';
const carrierId = 'adfe5868-3256-4fc4-80a3-27acb7c77404';
const sendMail = 'https://graph.microsoft.com/v1.0/me/sendMail';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function field(value) {
  return String(value || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function notification(job) {
  const facilityArrival = job.notice_kind === 'facility_arrival';
  const externalArrival = facilityArrival || job.notice_kind === 'broker_arrival';
  const arrival = job.notice_kind === 'arrival' || externalArrival;
  if (job.carrier_user_id !== carrierId || !uuid.test(job.load_id) || !uuid.test(arrival ? job.arrival_id : job.document_id)) {
    throw Error('Invalid office notice claim');
  }
  const load = field(job.load_number) || job.load_id;
  const broker = field(job.broker) || 'Broker not listed';
  const driver = field(job.driver) || 'Driver not listed';
  const received = new Date(job.received_at);
  if (!job.received_at || !Number.isFinite(received.valueOf())) throw Error('Invalid notice time');
  const chicago = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chicago',
  });
  const when = chicago.format(received);
  const link = new URL('/operator', portal);
  if (arrival) {
    const kind = job.stop_kind;
    const number = job.stop?.number;
    if (!['pickup','delivery'].includes(kind) || !Number.isSafeInteger(number) || number < 1) {
      throw Error('Invalid arrival stop');
    }
    const reported = job.reported_at == null ? received : new Date(job.reported_at);
    if (!Number.isFinite(reported.valueOf()) || reported > received) throw Error('Invalid reported arrival time');
    if (externalArrival) {
      const recipient = job.recipient;
      if (typeof recipient !== 'string' || recipient !== recipient.trim() || recipient.length > 254 ||
          !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient) || recipient === office) {
        throw Error('Invalid external arrival recipient');
      }
      const label = kind + ' ' + number;
      const location = [field(job.stop.place), field(job.stop.address)].filter(Boolean).join(', ');
      const zone = field(job.stop.zone) || 'America/Chicago';
      let time;
      try {
        time = new Intl.DateTimeFormat('en-US', {
          month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZone:zone, timeZoneName:'short',
        }).format(reported);
      } catch {
        time = reported.toISOString();
      }
      return {
        subject: `Narta Express | Arrived at ${label} | Load #${load}`,
        toRecipients: [{emailAddress: {address:recipient}}],
        body: {contentType:'Text', content:[
          'Hello,', '', `Our driver arrived at ${label}${location ? ' at ' + location : ''} on ${time} for load #${load}.`,
          '', 'Thank you,', 'Narta Express LLC', '', `Reference: RR-${facilityArrival ? 'FACILITY' : 'BROKER'}-ARRIVAL-${job.arrival_id}`,
        ].join('\n')},
      };
    }
    const delayed = received - reported >= 60_000;
    const location = [field(job.stop.place),field(job.stop.address)].filter(Boolean).join(' · ');
    return {
      subject: `[RoadReady] Arrived at ${kind} ${number} | ${driver} | Load #${load}`,
      toRecipients: [{emailAddress: {address: office}}],
      body: {contentType: 'Text', content: [
        `${driver} reported arrival at ${kind} ${number}.`, `Load: ${load}`, `Broker: ${broker}`,
        ...(location ? [`Location: ${location}`] : []), `Arrived: ${chicago.format(reported)} (Chicago time)`,
        ...(delayed ? [`RoadReady received the driver's report: ${when} (Chicago time)`] : []),
        '', `RoadReady: ${link.href}`, `Notification reference: RR-ARRIVAL-${job.arrival_id}`,
      ].join('\n')},
    };
  }
  link.searchParams.set('podInvoice', job.load_id);
  const event = job.addendum ? 'POD correction received' : 'POD received';
  return {
    subject: `[RoadReady] ${event} | ${broker} | Load #${load}`,
    toRecipients: [{emailAddress: {address: office}}],
    body: {contentType: 'Text', content: [
      job.addendum ? 'A driver filed a proof-of-delivery correction.' : 'A driver uploaded a proof of delivery.',
      '', `Broker: ${broker}`, `Load: ${load}`, `Driver: ${driver}`, `Received: ${when} (Chicago time)`,
      '', 'Review the load and invoice draft in RoadReady:', link.href,
      '', `Notification reference: RR-POD-${job.document_id}`,
    ].join('\n')},
  };
}

async function deliver(job, call, getToken, deps) {
  const {request} = deps;
  const facilityArrival = job.notice_kind === 'facility_arrival';
  const externalArrival = facilityArrival || job.notice_kind === 'broker_arrival';
  const arrival = job.notice_kind === 'arrival' || externalArrival;
  const advance = facilityArrival ? 'rr_facility_arrival_mail_advance' :
    externalArrival ? 'rr_broker_arrival_mail_advance' : arrival ? 'rr_office_arrival_mail_advance' : 'rr_office_pod_mail_advance';
  const mark = (status, reason = null, retryAfter = null) => call(advance, {
    ...(arrival ? {p_arrival:job.arrival_id} : {p_document:job.document_id}),
    p_claim:job.claim_id, p_status:status, p_reason:reason,
    ...(retryAfter !== null ? {p_retry_after_seconds:retryAfter} : {}),
  });
  const transport=outgoingMailMode(deps.getEnv('RR_MAIL_MODE'));
  const draftFirst=transport==='drafts',resend=transport==='resend';
  let message, token, original;
  try {
    message = notification(job);
  } catch {
    await mark('review', 'notice_scope_or_metadata');
    return;
  }
  // Office-only notices already appear in MyLoad. During the Hotmail Graph
  // outage they remain visible in-app rather than becoming failed email copies.
  if((draftFirst||resend)&&!externalArrival){
    if(!await mark('sending'))return false;
    await mark('review','Office notification available in MyLoad. Automatic Hotmail email paused.');
    return;
  }
  // Arrival notification emails are nonessential while Resend is being
  // introduced. No legacy Graph send is allowed as a silent fallback.
  if(resend){
    if(!await mark('sending'))return false;
    await mark('review','Office to review arrival notification in MyLoad. No Graph email sent.');
    return;
  }
  try {
    token = draftFirst?await officeDraftAccessToken(call,deps):await getToken();
  } catch {
    await mark('retry', 'hotmail_connection');
    return;
  }
  if (!arrival) {
    try {original=await officePodAttachment(job,call,deps);}
    catch {await mark('retry','original_lookup_failed');return;}
    if (original.copy && !original.file) {
      await mark('review','Requested original copy unavailable; open RoadReady and review.');
      return;
    }
    if (original.file) {
      message.attachments=[original.file];
      if (original.copy) message.subject=message.subject.replace('POD received','POD original copy').replace('POD correction received','POD correction original copy');
      message.body.content+='\n\nOriginal POD attached for office review and forwarding. Check the signature and load before sending to the broker.';
    } else {
      message.body.content+=original.status==='too_large'?'\n\nOriginal exceeds the direct Hotmail attachment limit. Open the private RoadReady link to retrieve it.':'\n\nOriginal could not be attached. Open the private RoadReady link to retrieve it.';
    }
  }
  // Any later ambiguity must be reconciled in Hotmail with the document reference.
  if (!await mark('sending')) return;
  if(draftFirst){
    try{
      const saved=await createVerifiedOfficeDraft({message:{...message,attachments:message.attachments||[]}},token,request,{allowNoAttachments:true});
      await mark('review','Unsent broker arrival draft saved in Hotmail; office must send and confirm.');
      return saved.status==='draft_ready';
    }catch(error){
      await mark(error.message==='draft_provider'?'retry':'review',
        'Check Hotmail Drafts before preparing another copy. No broker email was sent.');
      return false;
    }
  }
  let sent;
  try {
    sent = await request(sendMail, {
      method:'POST', redirect:'error', headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
      body:JSON.stringify({message, saveToSentItems:true}),
    });
  } catch {
    await mark('review', 'uncertain_delivery_check_hotmail');
    return;
  }
  if (sent.status === 202) await mark('accepted',arrival?null:original?.file?'POD original attached':original?.status==='too_large'?'POD original too large; private link only':'POD original unavailable; private link only');
  else if (sent.status === 403) {
    await mark('review', 'graph_forbidden_403_check_hotmail');
    return false;
  }
  else if (sent.status === 429) {
    const delay = retryAfterSeconds(sent);
    if (delay > 86400) await mark('review', 'graph_throttle_exceeds_retry_window');
    else await mark('retry', 'graph_rejected_429', delay);
    return false;
  }
  else if (sent.status === 401) await mark('retry', 'graph_rejected_401');
  else await mark('review', 'graph_'+sent.status+'_check_hotmail');
}

async function readTicket(req) {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(512);
  let used = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (used + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, used);
      used += value.length;
    }
    const {ticket} = JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)));
    return typeof ticket === 'string' && /^[a-f0-9]{64}$/.test(ticket) ? ticket : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function handleOfficeNotice(req, deps) {
  if (deps.getEnv('SUPABASE_URL')?.replace(/\/$/, '') !== project || !deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')) {
    return new Response(null, {status:503});
  }
  if (req.method !== 'POST') return new Response(null, {status:405, headers:{Allow:'POST'}});
  const ticket = await readTicket(req);
  if (!ticket) return new Response(null, {status:400});
  const call = (name, body) => rpc(name, body, deps);
  try {
    if (!await call('rr_office_pod_consume_wake', {p_ticket:ticket})) return new Response(null, {status:403});
    let session;
    const getToken = () => session ??= officeAccessToken(call, deps);
    for (let i = 0; i < 5; i++) {
      const job = await call('rr_stop_notice_claim', {p_broker_first:i % 2 === 1});
      if (!job) break;
      if (await deliver(job, call, getToken, deps) === false) break;
    }
    return new Response(null, {status:204});
  } catch {
    return new Response(null, {status:503});
  }
}
