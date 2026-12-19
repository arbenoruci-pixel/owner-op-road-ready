async function attachStopPacket(job,message,call,deps) {
  const ids=job.stop_documents;
  if(!ids.includes(job.document_id)||new Set(ids).size!==ids.length)throw Error('Invalid packet');
  const files=[]; let total=0;
  for(const id of ids){
    if(files.length>=30)break;
    const {file}=await officePodAttachment({...job,document_id:id},call,deps);
    if(!file)continue;
    if(total+file.contentBytes.length>19*1024*1024)continue;
    total+=file.contentBytes.length;
    files.push({...file,name:String(files.length+1).padStart(2,'0')+'-'+file.name});
  }
  if(files.length)message.attachments=files;
  message.body.content+='\n\nDelivery stop completed. Attached '+files.length+' of '+ids.length+' files.'+
    (files.length<ids.length?' Open the private RoadReady link above for the full set.':'')+
    '\nFor office review. Check the paperwork before forwarding.';
}
import {dispatchBrokerHold} from '../_shared/broker-hold.js';
import {processProductReturn} from './productReturn.js';
import {processReeferPhoto} from './reeferPhoto.js';
import {officePodAttachment} from './attachment.js';
import {portal, project, rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {automaticBrokerMail} from '../_shared/broker-thread-route.js';
import {retryAfterSeconds} from '../_shared/mail-request.js';

const office = 'nartaexpress@hotmail.com';
const carrierId = 'adfe5868-3256-4fc4-80a3-27acb7c77404';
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
        ...(!facilityArrival&&{internetMessageHeaders:[{name:'X-RoadReady-Broker-Arrival-Reference',value:job.arrival_id}]}),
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
  let message, token, original;
  try {
    message = notification(job);
  } catch {
    await mark('review', 'notice_scope_or_metadata');
    return;
  }
  try {
    token = await getToken();
  } catch {
    await mark('retry', 'narta_domain_unavailable');
    return;
  }
  if (!arrival && Array.isArray(job.stop_documents)) {
    try {await attachStopPacket(job,message,call,deps);} catch {await mark("retry","stop_packet_lookup_failed");return;}
  } else if (!arrival) {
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
  let mail={message};
  if(job.notice_kind==='broker_arrival'){
    try{mail=await automaticBrokerMail(call,mail,{loadId:job.load_id,jobId:job.arrival_id,
      event:job.stop_kind==='pickup'?'pickup_arrival':'delivery_arrival',recipient:job.recipient},deps);}
    catch{await mark('review','broker_email_routing_needs_review');return;}
  }
  // Any later ambiguity must be reconciled in Hotmail with the document reference.
  if (!await mark('sending')) return;
  let sent;
  try {
    sent = await submitNartaMail(mail,token,request,job.notice_kind==='broker_arrival'?'rr-broker-arrival-'+job.arrival_id:'rr-notice-'+job.claim_id);
  } catch {
    await mark('review', 'uncertain_delivery_check_resend');
    return;
  }
  if (sent.status === 202) await mark('accepted',arrival?null:Array.isArray(job.stop_documents)?'Office packet attached '+(message.attachments?.length||0)+' of '+job.stop_documents.length:original?.file?'POD original attached':original?.status==='too_large'?'POD original too large; private link only':'POD original unavailable; private link only');
  else if (sent.status === 403) {
    await mark('review', 'resend_forbidden_403');
    return false;
  }
  else if (sent.status === 429) {
    const delay = retryAfterSeconds(sent);
    if (delay > 86400) await mark('review', 'resend_throttle_exceeds_retry_window');
    else await mark('retry', 'resend_rejected_429', delay);
    return false;
  }
  else if (sent.status === 401) await mark('retry', 'resend_rejected_401');
  else await mark('review', 'resend_'+sent.status+'_review');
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
    try{await dispatchBrokerHold(call,deps);}catch{/* Durable owner card remains visible. */}
    let session;
    const getToken = () => session ??= nartaSender(call);
    // Separate from arrival notices and the BOL packet, with its own receipt.
    try { await processProductReturn(call,getToken,deps); }
    catch { /* The sweep reconciles interrupted claims without resending uncertain mail. */ }
    try { await processReeferPhoto(call,getToken,deps); }
    catch { /* An interrupted claim is reconciled by the existing minute sweep. */ }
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
