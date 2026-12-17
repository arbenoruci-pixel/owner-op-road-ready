// Header evidence stays separate from the AI extraction of the rate PDF.
// Only the exact assigned contact can connect a system sender to a dispatch team.
import {senderMatches,subjectMatches} from './broker-identity.js';
import {threadFromMessage,chooseAutomaticThread,normalizedAddress,validMessageId,operationalAddress,validateThread} from './broker-thread.js';
const office='nartaexpress@hotmail.com',docs='docs@nartaexpress.com',iel='do-not-reply@intxlog.io';
const addr=v=>normalizedAddress(v?.emailAddress?.address);
const headers=m=>[...(m.toRecipients||[]),...(m.ccRecipients||[])].map(addr);
const unique=a=>[...new Set(a)];
const booking=/\b(?:e?rate[\s_-]*(?:con\b|confirm(?:ation)?\b)|load\s+tender|carrier\s+(?:confirmation|tender))\b/i;
function ielKind(m,number){
  if(!/^\d{5,12}$/.test(number)||addr(m.from)!==iel||m.isDraft!==false||!headers(m).includes(office)||
    !/^<[a-z0-9._+-]+@intxlog\.io>$/i.test(m.internetMessageId||''))return '';
  const prefix='IEL PO '+number+' - ';
  if(m.subject===prefix+'Rate Confirmation Signed'&&m.hasAttachments===true)return 'signed';
  if(m.subject===prefix+'Rate Confirmation Ready')return 'ready';
  if(m.subject===prefix+'Carrier Info Sheet'&&m.hasAttachments===true)return 'sheet';
  return '';
}
export function rateContact(m,number){
  if(!m||m.isDraft!==false||!subjectMatches(m.subject,number)||!headers(m).includes(office)||!booking.test(m.subject))return '';
  if(ielKind(m,number)==='signed'){
    const teams=unique((m.ccRecipients||[]).map(addr).filter(a=>/^team[a-z0-9._-]+@intxlog\.com$/.test(a)));
    return teams.length===1?teams[0]:'';
  }
  const sender=addr(m.from);
  // A PDF without a contact requires corroboration from an explicit Reply-To
  // on the very same original, never an address guessed by the reader.
  const reply=unique((m.replyTo||[]).map(addr));
  return operationalAddress(sender)&&![office,docs].includes(sender)&&reply.length===1&&reply[0]===sender?sender:'';
}
function reply(m,to,cc,source){
  const thread={messageId:m.id,conversationId:m.conversationId,receivedAt:m.receivedDateTime,
    internetMessageId:m.internetMessageId,subject:/^re:/i.test(m.subject)?m.subject:'Re: '+m.subject,
    sender:addr(m.from),to,cc,source};
  try{validateThread(thread);return {mode:'thread',thread};}catch{return null;}
}
async function signedContact(signed,rows,assigned,number,read){
  // Exact signed template, independent corroboration from another IEL template
  // and a surname matching the existing Team mailbox. Never scan arbitrary body text.
  const team=/^team([a-z]{3,35})@intxlog\.com$/.exec(assigned)?.[1];
  if(!team)return '';
  const proof=rows.find(m=>['ready','sheet'].includes(ielKind(m,number))&&m.internetMessageId!==signed.internetMessageId&&
    Math.abs(Date.parse(m.receivedDateTime)-Date.parse(signed.receivedDateTime))<=86400000);
  if(!proof)return '';
  const contacts=await Promise.all([signed,proof].map(async meta=>{
    const body=await read(meta);
    const tail=body.split(/\bRegards\s*,/i);
    if(tail.length!==2)return '';
    const signature=tail[1].split(/Integrity Express Logistics/i)[0].slice(0,360);
    const found=unique((signature.match(/[a-z0-9._+-]+@intxlog\.com\b/gi)||[]).map(a=>a.toLowerCase()));
    if(found.length!==1||!operationalAddress(found[0]))return '';
    const local=found[0].split('@')[0];
    return new RegExp('\\b'+team+'\\b','i').test(signature)&&new RegExp('^[a-z]{1,4}'+team+'$').test(local)?found[0]:'';
  })).catch(()=>[]);
  return contacts[0]&&contacts[0]===contacts[1]?contacts[0]:'';
}
// A live broker reply can be on an operational conversation (arrival, pickup
// documents, ETA, etc.) rather than on the original tender. Never infer
// participants from body text, BCC, a forwarded copy or a different load.
const automatic=/\b(?:automatic reply|auto(?:matic)?[ -]?(?:reply|response)|out of (?:the )?office|undeliverable|delivery status notification|tracking (?:link|notification|request|update)|GPS update|load track|read receipt)\b/i;
const forwarding=/\b(?:fw|fwd|forwarded)\s*:/i;
const prefixes=/^(?:\s*(?:re\s*:|\[external(?: msg)?\]\s*:?))+/i;
function safeTopic(m,number){
  if(forwarding.test(m.subject)||automatic.test(m.subject)||m.sender&&addr(m.sender)!==addr(m.from))return false;
  const remainder=m.subject.toLowerCase().replaceAll(number.toLowerCase(),'[current]');
  return !/\b\d{6,}\b|\bload\s*(?:no\.?|number|#)\s*[:#]?\s*[\w-]*\d/i.test(remainder);
}
function activeExchange(exact,number,assigned,driver){
  const groups=new Map();
  for(const m of exact){
    const t=threadFromMessage(m,number,assigned);
    if(!t)continue;
    const people=headers(m);
    if(t.unverifiedRecipients.some(a=>a!==driver||!people.includes(a))||
      (m.replyTo||[]).some(r=>!senderMatches(addr(r),assigned)))continue;
    const topic=m.subject.replace(prefixes,'').trim().toLowerCase().replace(/\s+/g,' ');
    const k=JSON.stringify([t.conversationId,topic]);
    if(!groups.has(k))groups.set(k,[]);
    const isReply=/re\s*:/i.test(m.subject.match(prefixes)?.[0]||'');
    groups.get(k).push({m,t,people,isReply});
  }
  const byTime=(a,b)=>Date.parse(b.t.receivedAt)-Date.parse(a.t.receivedAt)||a.t.messageId.localeCompare(b.t.messageId);
  const exchanges=[];
  for(const group of groups.values()){
    group.sort(byTime);
    const latest=group.find(r=>r.isReply);
    if(!latest)continue;
    const rows=group.slice(group.indexOf(latest));
    const proof=rows.find(({t,people})=>t.sender===assigned||people.includes(assigned));
    if(!proof)continue;
    const t=latest.t;
    const to=unique([assigned,...t.to]).filter(a=>a!==driver);
    const cc=unique([...t.cc,...rows.flatMap(r=>[...r.t.to,...r.t.cc])])
      .filter(a=>!to.includes(a)&&a!==driver&&senderMatches(a,assigned));
    if(driver&&rows.some(r=>r.people.includes(driver)))cc.push(driver);
    const route=reply(latest.m,to,cc,'active_exchange');
    if(!route)continue;
    // Revalidate only messages that actually establish the assignment or
    // supply a recipient absent from the newer message headers.
    const witnesses=new Set([latest,proof]);
    const remaining=new Set([...to,...cc]);
    const accountFor=row=>{
      for(const a of [...row.t.to,...row.t.cc])remaining.delete(a);
    };
    for(const row of witnesses)accountFor(row);
    for(const row of rows){
      if(!remaining.size)break;
      if([...row.t.to,...row.t.cc].some(a=>remaining.has(a))){
        witnesses.add(row);accountFor(row);
      }
    }
    if(!remaining.size)exchanges.push({...latest,route,witnesses:[...witnesses].map(r=>r.m)});
  }
  exchanges.sort(byTime);
  if(exchanges.length>1&&Date.parse(exchanges[0].t.receivedAt)===Date.parse(exchanges[1].t.receivedAt))return null;
  return exchanges[0];
}
export async function resolveBooking(rows,number,assigned,notBefore,read,prior=[],driverEmail='',verifyExchange){
  const since=Date.parse(notBefore);
  if(!Number.isFinite(since)||!operationalAddress(assigned))return {mode:'broker',reason:'unverified_team'};
  const exact=rows.filter(m=>m&&m.isDraft===false&&m.id&&m.conversationId&&validMessageId(m.internetMessageId)&&
    subjectMatches(m.subject,number)&&safeTopic(m,number)&&Date.parse(m.receivedDateTime)>=since&&Date.parse(m.receivedDateTime)<=Date.now()+300000);
  const driver=normalizedAddress(driverEmail);
  const participant=operationalAddress(driver)&&![office,docs,assigned].includes(driver)?driver:'';
  // Bound Graph reads independently of the number of messages. Remove
  // a failed candidate before falling back so it cannot reappear as a tender.
  const checked=new Set();
  for(;;){
    const live=activeExchange(exact,number,assigned,participant);
    if(!live)break;
    if(!verifyExchange)return live.route;
    const pending=live.witnesses.filter(m=>!checked.has(m));
    if(pending.length+checked.size>8)return {mode:'broker',reason:'incomplete_mailbox'};
    let valid;
    try{valid=await Promise.all(pending.map(m=>verifyExchange(m)));}
    catch{return {mode:'broker',reason:'mailbox_unavailable'};}
    for(const [i,m] of pending.entries()){
      checked.add(m);
      if(!valid[i])exact.splice(exact.indexOf(m),1);
    }
    if(valid.every(Boolean))return live.route;
  }
  const human=exact.map(m=>threadFromMessage(m,number,assigned)).filter(Boolean);
  const normal=chooseAutomaticThread({candidates:human});
  // Some carriers receive both a portal link and an attached eRate, each
  // with a different Conversation-ID. An assigned sender's actual document
  // is decisive only if every other booking's contacts are already covered.
  if(!normal.thread&&normal.reason==='ambiguous_thread'){
    const tenders=human.filter(t=>booking.test(t.subject));
    const originals=tenders.filter(t=>t.sender===assigned&&
      exact.some(m=>m.id===t.messageId&&m.hasAttachments===true));
    const candidate=originals[0];
    if(candidate&&new Set(originals.map(t=>t.conversationId)).size===1&&
       !tenders.some(t=>t.unverifiedRecipients?.length||[...t.to,...t.cc].some(a=>![...candidate.to,...candidate.cc].includes(a)))){
      const selected=chooseAutomaticThread({candidates:human.filter(t=>t.conversationId===candidate.conversationId)});
      if(selected.thread)return selected;
    }
  }
  const signed=exact.filter(m=>ielKind(m,number)==='signed'&&rateContact(m,number)===assigned);
  // A real reply on the booking is stronger than an unattended rate system.
  if(normal.thread&&booking.test(normal.thread.subject))return normal;
  if(signed.length){
    const m=signed.sort((a,b)=>Date.parse(b.receivedDateTime)-Date.parse(a.receivedDateTime))[0];
    const extra=await signedContact(m,exact,assigned,number,read);
    const cc=unique([...headers(m),...(m.replyTo||[]).map(addr),extra])
      .filter(a=>a!==assigned&&operationalAddress(a)&&senderMatches(a,assigned));
    return reply(m,[assigned],cc,'iel_signed')||{mode:'broker',reason:'unverified_team'};
  }
  if(normal.thread||normal.reason!=='no_matching_thread')return normal;
  // Same-domain automated tenders are reply anchors only. Never send to the bot.
  const bots=exact.filter(m=>/^(?:do[._-]?not[._-]?reply|no[._-]?reply)@/.test(addr(m.from))&&
    senderMatches(addr(m.from),assigned)&&booking.test(m.subject)&&headers(m).includes(office)&&
    [...headers(m),...(m.replyTo||[]).map(addr)].includes(assigned));
  if(new Set(bots.map(m=>m.conversationId)).size===1){
    const m=bots.sort((a,b)=>Date.parse(b.receivedDateTime)-Date.parse(a.receivedDateTime))[0];
    const cc=unique(bots.flatMap(b=>[...headers(b),...(b.replyTo||[]).map(addr)]))
      .filter(a=>a!==assigned&&operationalAddress(a)&&senderMatches(a,assigned));
    return reply(m,[assigned],cc,'system_tender')||{mode:'broker',reason:'unverified_team'};
  }
  // No booking: rejoin our own original broker arrival, never an office notice.
  for(const sent of prior.slice(0,4)){
    const m=exact.find(x=>addr(x.from)===docs&&x.subject===sent.subject&&
      x.toRecipients?.length===1&&addr(x.toRecipients[0])===assigned&&x.ccRecipients?.some(r=>addr(r)===office)&&
      /@email\.amazonses\.com>$/i.test(x.internetMessageId));
    if(!m)continue;
    const body=await read(m);
    if(!body.replace(/\s/g,'').endsWith('Reference:RR-BROKER-ARRIVAL-'+sent.id))continue;
    const route=reply(m,[assigned],[],'confirmed_arrival');
    if(route){route.thread.arrivalId=sent.id;return route;}
  }
  return normal;
}
