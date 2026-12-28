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
// Never use an old recipient list to fill a contact removed by the newest
// dispatcher. A change of team or an unreadable To/Cc goes to the owner.
const uncertain=reason=>({mode:'broker',reason});
const recipients=t=>[...t.to,...t.cc];
const byTime=(a,b)=>Date.parse(b.receivedDateTime)-Date.parse(a.receivedDateTime);
function reviewedTeam(m,number,assigned,driver){
  const t=threadFromMessage(m,number,assigned);
  if(!t||!recipients(t).includes(assigned)||
     t.unverifiedRecipients.some(a=>a!==driver||!headers(m).includes(a))||
     (m.replyTo||[]).some(r=>!senderMatches(addr(r),assigned)))return null;
  return t;
}
export async function resolveBooking(rows,number,assigned,notBefore,read,prior=[],driverEmail='',verifyExchange){
  const since=Date.parse(notBefore);
  if(!Number.isFinite(since)||!operationalAddress(assigned))return uncertain('unverified_team');
  const matching=rows.filter(m=>m&&m.isDraft===false&&subjectMatches(m.subject,number)&&
    Date.parse(m.receivedDateTime)>=since&&Date.parse(m.receivedDateTime)<=Date.now()+300000);
  const exact=matching.filter(m=>m.id&&m.conversationId&&validMessageId(m.internetMessageId)&&safeTopic(m,number));
  const driver=normalizedAddress(driverEmail);
  const participant=operationalAddress(driver)&&![office,docs,assigned].includes(driver)?driver:'';
  const dispatch=matching.filter(m=>senderMatches(addr(m.from),assigned)&&operationalAddress(addr(m.from))&&
    !automatic.test(m.subject)&&!forwarding.test(m.subject)).sort(byTime);
  const latest=dispatch[0];
  if(latest){
    const current=exact.includes(latest)&&reviewedTeam(latest,number,assigned,participant);
    if(!current)return uncertain('unverified_team');
    const visible=new Set(recipients(current));
    for(const previous of dispatch.slice(1)){
      if(byTime(latest,previous)===0&&latest.id!==previous.id)return uncertain('ambiguous_thread');
      if(!exact.includes(previous))continue;
      const priorTeam=reviewedTeam(previous,number,assigned,participant);
      if(!priorTeam)continue;
      if(recipients(priorTeam).some(a=>a!==participant&&!visible.has(a)))
        return uncertain(current.conversationId===priorTeam.conversationId?'unverified_team':'ambiguous_thread');
    }
    // Check the exact parent again before trusting any of its participants.
    if(verifyExchange){
      try{if(!await verifyExchange(latest))return uncertain('unverified_team');}
      catch{return uncertain('mailbox_unavailable');}
    }
    if(/re\s*:/i.test(latest.subject.match(prefixes)?.[0]||'')){
      const to=unique([assigned,...current.to]).filter(a=>a!==participant);
      const cc=recipients(current).filter(a=>!to.includes(a));
      return reply(latest,to,cc,'active_exchange')||uncertain('unverified_team');
    }
  }
  const human=exact.map(m=>threadFromMessage(m,number,assigned)).filter(t=>t&&recipients(t).includes(assigned));
  const normal=chooseAutomaticThread({candidates:human});
  // A fallback tender may not override a newer operational message or
  // restore an earlier CC that was not verified on the latest parent.
  if(latest&&normal.thread&&normal.thread.messageId!==latest.id)return uncertain('ambiguous_thread');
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
      if(selected.thread&&selected.thread.messageId===latest?.id)return selected;
    }
  }
  const signed=exact.filter(m=>ielKind(m,number)==='signed'&&rateContact(m,number)===assigned);
  // A real reply on the booking is stronger than an unattended rate system.
  if(normal.thread&&booking.test(normal.thread.subject))return normal;
  if(signed.length&&!latest){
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
  // Highway may issue several originals for the same order. Only the assigned
  // broker and their visible team can receive a reply, never the portal.
  const highway='no-reply@highway.com';
  const notices=matching.filter(m=>addr(m.from)===highway&&
    / Rate Confirmation for order: /i.test(m.subject)).sort(byTime);
  if(notices.length&&!latest){
    const parent=notices[0];
    if(!verifyExchange||assigned.endsWith('@highway.com')||[office,docs,participant].includes(assigned))
      return uncertain('unverified_team');
    let team;
    for(const m of notices){
      if(!exact.includes(m)||addr(m.sender)!==highway||
         !/^[^\r\n]+ Rate Confirmation for order: /.test(m.subject)||
         !m.subject.endsWith(' Rate Confirmation for order: '+number)||
         !(m.toRecipients||[]).map(addr).includes(office)||!headers(m).includes(assigned))
        return uncertain('unverified_team');
      const people=unique([...headers(m),...(m.replyTo||[]).map(addr)])
        .filter(a=>a!==office&&a!==highway).sort();
      if(people.length>7||people.some(a=>!operationalAddress(a)||a===docs||a===participant||!senderMatches(a,assigned)))
        return uncertain('unverified_team');
      if(team&&(parent.subject!==m.subject||JSON.stringify(team)!==JSON.stringify(people)))
        return uncertain('ambiguous_thread');
      team=people;
    }
    try{if(!await verifyExchange(parent))return uncertain('unverified_team');}
    catch{return uncertain('mailbox_unavailable');}
    return reply(parent,[assigned],team.filter(a=>a!==assigned),'highway_tender')||uncertain('unverified_team');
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
