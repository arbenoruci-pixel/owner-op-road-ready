// Reply routing is deterministic and automatic for a verified booking thread. Never parse recipients from email
// arbitrary text, reuse a prior shipment's addresses, or copy a hidden BCC recipient.
import {senderMatches,subjectMatches} from './broker-identity.js';
export const routingEvents=Object.freeze(['pickup_arrival','pickup_documents','delivery_arrival','pod']);
const own=new Set(['nartaexpress@hotmail.com','docs@nartaexpress.com']);
const email=/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
export const normalizedAddress=value=>typeof value==='string'&&value.length<=254&&email.test(value.trim())?value.trim().toLowerCase():'';
export const validMessageId=value=>typeof value==='string'&&value.length<=300&&/^<[!-;=?-~]+@[!-;=?-~]+>$/.test(value)&&!/[<>\s]/.test(value.slice(1,-1));
const safeSubject=value=>typeof value==='string'&&value.trim().length>0&&value.length<=246&&!/[\x00-\x1f\x7f]/.test(value);
function list(values){
  if(!Array.isArray(values))return [];
  return values.map(v=>normalizedAddress(v?.emailAddress?.address)).filter(Boolean);
}
export const operationalAddress=a=>!!normalizedAddress(a)&&!/^(?:do[._-]?not[._-]?reply|no[._-]?reply|postmaster|mailer-daemon|accounting|billing|payments?|invoic(?:es?|ing)|claims|collections|tracking|chaintracking|support|remittance|unsubscribe|notifications?|automated)(?:[+._-][^@]*)?@/i.test(a);
const unique=values=>[...new Set(values)];
export function threadFromMessage(message,loadNumber,assignedBroker){
  if(!message||message.isDraft===true||!message.id||message.id.length>2048||
     !subjectMatches(message.subject,loadNumber)||!safeSubject(message.subject)||
     !validMessageId(message.internetMessageId))return null;
  const sender=normalizedAddress(message.from?.emailAddress?.address);
  if(!operationalAddress(sender)||own.has(sender)||!senderMatches(sender,assignedBroker))return null;
  const groups=[message.replyTo,message.toRecipients,message.ccRecipients];
  if(groups.some(g=>g!=null&&(!Array.isArray(g)||g.some(r=>!normalizedAddress(r?.emailAddress?.address)))))return null;
  // A broker message must actually have been addressed to this office.
  if(![...list(message.toRecipients),...list(message.ccRecipients)].some(a=>own.has(a)))return null;
  if(typeof message.conversationId!=='string'||!message.conversationId||message.conversationId.length>2048||
     !Number.isFinite(Date.parse(message.receivedDateTime)))return null;
  const replies=list(message.replyTo);
  const to=unique([...replies,sender,...list(message.toRecipients)]).filter(a=>!own.has(a)&&operationalAddress(a));
  const cc=unique(list(message.ccRecipients)).filter(a=>!own.has(a)&&operationalAddress(a)&&!to.includes(a));
  if(!to.length||to.length+cc.length>7)return null;
  // Third-party or other broker domains need office verification. Never
  // automatically send documents to them, even if a message lists them.
  const unverifiedRecipients=[...to,...cc].filter(a=>!senderMatches(a,assignedBroker));
  const subject=/^re:\s*/i.test(message.subject)?message.subject:'Re: '+message.subject;
  if(!safeSubject(subject))return null;
  return {messageId:message.id,internetMessageId:message.internetMessageId,conversationId:message.conversationId,
    receivedAt:message.receivedDateTime,subject,to,cc,sender,unverifiedRecipients};
}
export function validateThread(thread){
  if(!thread||!validMessageId(thread.internetMessageId)||!safeSubject(thread.subject)||!/^re:\s*/i.test(thread.subject)||
     !Array.isArray(thread.to)||!Array.isArray(thread.cc)||thread.to.length<1||thread.to.length+thread.cc.length>7||
     ![...thread.to,...thread.cc].every(a=>normalizedAddress(a)===a&&!own.has(a))||
     new Set([...thread.to,...thread.cc]).size!==thread.to.length+thread.cc.length)throw Error('invalid_broker_thread');
  return thread;
}
export async function threadKey(thread){
  validateThread(thread);
  const data=JSON.stringify([thread.messageId,thread.internetMessageId,thread.conversationId,thread.subject,thread.to,thread.cc,thread.sender]);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))),n=>n.toString(16).padStart(2,'0')).join('');
}
// Select the actual booking conversation, not a newer tracking-system
// notification with the same shipment number. Never merge unrelated threads.
export function chooseAutomaticThread({candidates=[],incomplete=false}={}){
  if(incomplete)return {mode:'broker',reason:'incomplete_mailbox'};
  const groups=new Map();
  for(const t of candidates){
    try{validateThread(t);}catch{continue;}
    if(!t.conversationId||!Number.isFinite(Date.parse(t.receivedAt)))continue;
    if(!groups.has(t.conversationId))groups.set(t.conversationId,[]);
    groups.get(t.conversationId).push(t);
  }
  if(!groups.size)return {mode:'broker',reason:'no_matching_thread'};
  const booking=[...groups.values()].filter(g=>g.some(t=>/\b(?:load\s+tender|rate[\s-]*(?:confirmation|con\b)|carrier\s+(?:confirmation|tender))\b/i.test(t.subject)));
  let group;
  if(booking.length===1)group=booking[0];
  else if(booking.length>1){
    // Outlook may split the original tender and its replies into distinct
    // conversation IDs. Only recognize them as equivalent when the exact
    // normalized subject, verified sender and explicit recipient set agree.
    // Never union participants from different conversations.
    const normalize=s=>s.replace(/^\s*(?:(?:re|fw|fwd):\s*|\[external msg\]:?\s*)+/i,'').replace(/\s+/g,' ').trim().toLowerCase();
    const explicit=booking.map(g=>g.filter(t=>t.to.length+t.cc.length>1)
      .sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt)||a.messageId.localeCompare(b.messageId))[0]);
    const signature=t=>t&&JSON.stringify([normalize(t.subject),t.sender,[...new Set([...t.to,...t.cc])].sort()]);
    if(explicit.some(t=>!t||t.unverifiedRecipients?.length)||new Set(explicit.map(signature)).size!==1)
      return {mode:'broker',reason:'ambiguous_thread'};
    // Use the newest actual message as the reply anchor, with its own To/CC.
    group=explicit;
  }
  else if(groups.size===1)group=[...groups.values()][0];
  else return {mode:'broker',reason:'ambiguous_thread'};
  // Keep the newest explicit group addressed to the office. A later automated
  // notification or one-to-one acknowledgement must not drop the booked team.
  const ordered=group.slice().sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt)||a.messageId.localeCompare(b.messageId));
  const chosen=ordered.find(t=>t.to.length+t.cc.length>1)||ordered[0];
  if(chosen.unverifiedRecipients?.length)return {mode:'broker',reason:'unverified_team'};
  const {messageId,internetMessageId,conversationId,receivedAt,subject,sender}=chosen;
  // Keep team members from earlier To/Cc lines in this verified conversation.
  // Ignore lists that included third parties. Never union separately matched shipments.
  const other=ordered.filter(t=>t.conversationId===conversationId&&!t.unverifiedRecipients?.length&&
    t.sender&&senderMatches(t.sender,sender));
  const to=[...chosen.to],cc=unique([...chosen.cc,...other.flatMap(t=>[...t.to,...t.cc])])
    .filter(a=>!to.includes(a)&&operationalAddress(a)&&senderMatches(a,sender));
  if(to.length+cc.length>7)return {mode:'broker',reason:'unverified_team'};
  return {mode:'thread',thread:{messageId,internetMessageId,conversationId,receivedAt,subject,to,cc,sender}};
}
// Only service-worker callers can attach the database-pinned routing snapshot.
// Keep the assigned recipient in the original request for existing authorization
// checks; the outbound provider receives the separately approved Reply-All set.
export function routeBrokerMail(mail,route){
  if(route?.mode!=='thread'||!route.thread?.messageId||!route.thread.conversationId||
     route.thread.source==='confirmed_arrival'||route.thread.unverifiedRecipients?.length)
    throw Error('broker_route_unavailable');
  validateThread(route.thread);
  const input=typeof mail==='string'?JSON.parse(mail):mail;
  if(!input?.message)throw Error('invalid_broker_message');
  return {...input,message:{...input.message,roadReadyBrokerThread:route.thread}};
}
export async function routedBrokerMail(call,mail,{loadId,jobId,event,recipient,startedParts=0}){
  const route=await call('rr_broker_mail_route_snapshot',{p_load_id:loadId,p_job_id:jobId,p_event:event,
    p_recipient:recipient,p_started_parts:startedParts});
  if(route?.mode==='thread'&&['pickup_arrival','delivery_arrival'].includes(event)){
    const input=typeof mail==='string'?JSON.parse(mail):mail;
    if(!input?.message?.internetMessageHeaders?.length)mail={...input,message:{...input.message,
      internetMessageHeaders:[{name:'X-RoadReady-Broker-Arrival-Reference',value:jobId}]}};
  }
  return routeBrokerMail(mail,route);
}
