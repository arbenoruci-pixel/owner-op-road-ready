import {resolveBooking,rateContact} from './broker-booking.js';
import {brokerScope,senderMatches,validLoadNumber,subjectMatches,approvedOrderAlias,aliasTeamMatches} from './broker-identity.js';
export {brokerScope,senderMatches,validLoadNumber,subjectMatches};
import {threadFromMessage,threadKey} from './broker-thread.js';
import {rateCandidate} from './rate-mail-intake.js';
import {FIRSTLINE_RECEIPT_SENDER,firstlineMetadata,firstlineEvidence,firstlineSubmission,isFirstlineMail} from './intake-learning.js';
export const officeMailbox='nartaexpress@hotmail.com';
const clean=(value,max)=>String(value??'').slice(0,max);
function verifiedAlias(m,load,sender){
  const alias=approvedOrderAlias(load.number,load.brokerEmail,load.mailAlias);
  if(!alias||!subjectMatches(m.subject,alias)||!senderMatches(sender,load.brokerEmail)||
      sender==='chaintracking@triplettransport.com')return false;
  const people=[sender,...[...(m.toRecipients||[]),...(m.ccRecipients||[])].map(r=>String(r?.emailAddress?.address||'').toLowerCase())];
  return people.includes(officeMailbox)&&aliasTeamMatches(load.number,people);
}
export function identifyBrokerMail(messages,loads){
  const out=[],seen=new Set();
  for(const m of messages||[]){
    const sender=clean(m.from?.emailAddress?.address,320).toLowerCase();
    if(!m.id||m.id.length>2048||m.isDraft||!sender||sender===officeMailbox||!Number.isFinite(Date.parse(m.receivedDateTime)))continue;
    // Factor replies and our own invoice CCs belong only in deterministic intake.
    if(isFirstlineMail(sender,m.subject))continue;
    const trustedTracking=sender==='noreply@truckertools.com'&&/\bload track\b/i.test(m.subject||'');
    const trackingNumbers=trustedTracking?[...String(m.bodyPreview||'').matchAll(/\bload\s*(?:number\s*[:#]?|#)?\s*([a-z0-9-]{3,30})\b/gi)].map(x=>x[1].toLowerCase()).filter(x=>/\d/.test(x)):[];
    const possible=loads.filter(l=>subjectMatches(m.subject,l.number)||verifiedAlias(m,l,sender)||trackingNumbers.includes(String(l.number).toLowerCase()));
    if(possible.length!==1)continue;
    const load=possible[0];
    const key=load.id+'\0'+m.id;
    if(seen.has(key))continue;
    seen.add(key);
    out.push({loadId:load.id,messageId:m.id,subject:clean(m.subject,300),sender,receivedAt:m.receivedDateTime,
      senderMatched:senderMatches(sender,load.brokerEmail),hasAttachments:m.hasAttachments===true});
  }
  return out;
}
const safeOutlookLink=value=>{try{const u=new URL(value);return u.protocol==='https:'&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(u.hostname)?u.href:'';}catch{return '';}};
const base='https://graph.microsoft.com/v1.0/me/messages';
const validUrl=value=>{
  const u=new URL(value);
  if(u.origin!=='https://graph.microsoft.com'||u.username||u.password||u.hash||
     !/^\/v1\.0\/me\/messages(?:\/[^/]+)?$/i.test(u.pathname))throw Error('graph_url');
  return u;
};
export function createBrokerMailbox({token,request}){
  async function get(raw,plain=false){
    const url=validUrl(raw),res=await request(url.href,{headers:{Authorization:'Bearer '+token,
      Prefer:plain?'IdType="ImmutableId", outlook.body-content-type="text"':'IdType="ImmutableId"',Accept:'application/json'},redirect:'error'});
    if(!res.ok)throw Error(res.status===429?'graph_throttled':'graph_read');
    const reader=res.body?.getReader();if(!reader)throw Error('graph_body');
    let size=0;const chunks=[];
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024)throw Error('graph_size');chunks.push(value);}}
    finally{await reader.cancel().catch(()=>{});}
    return JSON.parse(await new Blob(chunks).text());
  }
  const fields='id,subject,from,receivedDateTime,isDraft,hasAttachments';
  async function pickupSource(id){
    if(typeof id!=='string'||!id||id.length>2048||/[\s/]/.test(id)||id==='.'||id==='..')throw Error('pickup_source');
    const params=new URLSearchParams({'$select':fields+',sender,toRecipients,ccRecipients,uniqueBody,bodyPreview,internetMessageHeaders'});
    return get(base+'/'+encodeURIComponent(id)+'?'+params,true);
  }
  async function recentScan(from,to,loads,observe){
    const params=new URLSearchParams({'$filter':'receivedDateTime ge '+from+' and receivedDateTime le '+to,
      '$orderby':'receivedDateTime asc','$select':fields+',toRecipients,ccRecipients,bodyPreview','$top':'100'});
    let url=base+'?'+params;const seen=new Set(),matches=[],rateMessages=[];
    for(let n=0;n<10&&url;n++){
      if(seen.has(url))throw Error('graph_pagination');
      seen.add(url);
      const p=await get(url);
      if(!Array.isArray(p.value))throw Error('graph_response');
      matches.push(...identifyBrokerMail(p.value,loads));
      if(observe)observe(p.value);
      rateMessages.push(...p.value.map(rateCandidate).filter(Boolean));
      url=p['@odata.nextLink']||'';
      if(url&&validUrl(url).pathname!=='/v1.0/me/messages')throw Error('graph_pagination');
    }
    if(url)throw Error('graph_window_incomplete');
    return {matches:[...new Map(matches.map(m=>[m.loadId+'\0'+m.messageId,m])).values()],
      rateMessages:[...new Map(rateMessages.map(m=>[m.messageId,m])).values()]};
  }
  async function recent(from,to,loads){return (await recentScan(from,to,loads)).matches;}
  async function operationalSource(item){
    const p=new URLSearchParams({'$select':fields+',uniqueBody,bodyPreview,toRecipients,ccRecipients'});
    const m=await get(base+'/'+encodeURIComponent(item.messageId)+'?'+p,true);
    const sender=String(m.from?.emailAddress?.address||'').toLowerCase();
    if(m.isDraft||m.id!==item.messageId||sender!==String(item.sender).toLowerCase()||
       m.uniqueBody?.contentType?.toLowerCase()!=='text'||typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000)throw Error('operational_source');
    const matched=identifyBrokerMail([m],[{id:item.loadId,number:item.loadNumber,brokerEmail:item.brokerEmail,mailAlias:item.mailAlias}])[0];
    if(!matched||(!matched.senderMatched&&sender!=='noreply@truckertools.com'))throw Error('operational_identity');
    return m.uniqueBody.content;
  }
  // Header-only, bounded search. A full initial page is not proof that a
  // later tracking notification is the only conversation for this load.
  async function subjectHeaders(loadNumber,select,includeRoute){
    const limit=includeRoute?100:40,seen=new Set(),ids=new Set(),value=[];
    let next=base+'?'+new URLSearchParams({'$search':'"subject:'+loadNumber+'"','$select':select,'$top':String(limit)});
    for(let i=0;i<(includeRoute?3:1);i++){
      if(seen.has(next))break;
      seen.add(next);
      let page;
      try{
        if(validUrl(next).pathname!=='/v1.0/me/messages')break;
        page=await get(next);
        if(!Array.isArray(page.value)||page.value.length>limit)throw Error('graph_response');
      }catch(e){if(!i)throw e;break;}
      for(const row of page.value){
        if(!row?.id||ids.has(row.id))return {value,incomplete:true};
        ids.add(row.id);value.push(row);
      }
      next=page['@odata.nextLink'];
      if(!next)return {value,incomplete:page.value.length===limit};
    }
    return {value,incomplete:true};
  }
  // Use mailbox metadata, including our Sent Items and the domain sender's
  // CC copy. Hold if another attachment went out for this load after the ask.
  async function verifyFollowup(item,job){
    const start=Date.parse(job.requestedAt);
    if(!Number.isFinite(start)||item.loadNumber!==job.loadNumber||
       String(item.brokerEmail||'').toLowerCase()!==job.recipient)return false;
    const args=new URLSearchParams({'$filter':'receivedDateTime ge '+new Date(start-2000).toISOString(),
      '$select':fields+',toRecipients,ccRecipients,replyTo,sentDateTime,conversationId','$top':'100'});
    const thread=job.route.thread;
    const team=new Set([job.recipient,...thread.to,...thread.cc]);
    const alias=approvedOrderAlias(job.loadNumber,job.recipient,job.mailAlias);
    const matches=subject=>subjectMatches(subject,job.loadNumber)||(alias&&subjectMatches(subject,alias));
    const own=new Set([officeMailbox,'docs@nartaexpress.com']);
    const addr=x=>String(x?.emailAddress?.address||'').toLowerCase();
    let verified=false,next=base+'?'+args;
    const seen=new Set();
    for(let i=0;next&&i<4;i++){
      if(seen.has(next)||validUrl(next).pathname!=='/v1.0/me/messages')return false;
      seen.add(next);
      const page=await get(next);
      if(!Array.isArray(page.value))return false;
      for(const row of page.value){
        const sender=addr(row.from);
        const addressed=[...(row.toRecipients||[]),...(row.ccRecipients||[])].map(addr);
        if(row.id===item.messageId){
          // A new request cannot revive another conversation, or authorize
          // re-adding a person removed from the dispatch team.
          const visible=new Set([sender,...addressed,...(row.replyTo||[]).map(addr)]);
          if(row.isDraft!==false||sender!==item.sender||!team.has(sender)||!matches(row.subject)||
             row.conversationId!==thread.conversationId||row.id!==thread.messageId||
             !addressed.some(x=>own.has(x))||[...visible].some(x=>!own.has(x)&&!team.has(x))||
             [...team].some(x=>x!==job.driverEmail&&!visible.has(x))||
             (row.replyTo||[]).some(x=>!team.has(addr(x))||!senderMatches(addr(x),job.recipient))||
             Math.abs(Date.parse(row.receivedDateTime)-start)>1000||!Number.isFinite(Date.parse(row.receivedDateTime)))return false;
          verified=true;
        }
        if(!row.isDraft&&own.has(sender)&&row.hasAttachments!==false&&
           (!row.sentDateTime||Date.parse(row.sentDateTime)>=start-1000)&&
           (matches(row.subject)||row.conversationId===thread.conversationId)&&
           addressed.some(x=>team.has(x)||senderMatches(x,job.recipient)))return false;
      }
      next=page['@odata.nextLink'];
    }
    return !next&&verified;
  }
  async function requirements(loadNumber,brokerEmail,{includeRoute=false}={}){
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const page=await subjectHeaders(loadNumber,includeRoute?threadFields:fields+',webLink',includeRoute);
    let incomplete=page.incomplete;
    const routeCandidate=includeRoute?await bookingPage(page,loadNumber,brokerEmail,new Date(Date.now()-7*86400000).toISOString()):undefined;
    const exact=page.value.filter(m=>!m.isDraft&&subjectMatches(m.subject,loadNumber)&&m.from?.emailAddress?.address?.toLowerCase()!==officeMailbox&&
      !isFirstlineMail(clean(m.from?.emailAddress?.address,320).toLowerCase(),m.subject));
    const matched=exact.filter(m=>senderMatches(m.from?.emailAddress?.address,brokerEmail));
    const sources=[];
    if(matched.length>12)incomplete=true;
    for(const meta of matched.slice(0,12)){
      try{
        const p=new URLSearchParams({'$select':fields+',uniqueBody,webLink'});
        const m=await get(base+'/'+encodeURIComponent(meta.id)+'?'+p,true);
        if(m.isDraft||!subjectMatches(m.subject,loadNumber)||!senderMatches(m.from?.emailAddress?.address,brokerEmail)||
          m.uniqueBody?.contentType?.toLowerCase()!=='text'||typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000){incomplete=true;continue;}
        if(sources.reduce((n,x)=>n+x.body.length,0)+m.uniqueBody.content.length>80000){incomplete=true;break;}
        let webLink='';try{const u=new URL(m.webLink);if(u.protocol==='https:'&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(u.hostname))webLink=u.href;}catch{}
        sources.push({messageId:m.id,subject:clean(m.subject,300),sender:clean(m.from?.emailAddress?.address,320),receivedAt:m.receivedDateTime||'',
          body:m.uniqueBody.content,webLink,hasAttachments:m.hasAttachments===true});
      }catch{incomplete=true;}
    }
    const unmatchedMessages=exact.filter(m=>!senderMatches(m.from?.emailAddress?.address,brokerEmail)).map(m=>({
      messageId:clean(m.id,2048),subject:clean(m.subject,300),sender:clean(m.from?.emailAddress?.address,320),receivedAt:m.receivedDateTime||'',webLink:safeOutlookLink(m.webLink)
    }));
    return {sources,incomplete,unmatchedSenders:unmatchedMessages.length,unmatchedMessages,searchScope:'Exact load number in subject and matching broker sender',...(includeRoute?{routeCandidate}:{})};
  }
  const threadFields=fields+',internetMessageId,conversationId,replyTo,toRecipients,ccRecipients,webLink,sender';
  async function verifyExchange(meta){
    // Fetch headers for a selected reply only. Bulk Graph searches stay small.
    const q=new URLSearchParams({'$select':threadFields+',internetMessageHeaders'});
    const m=await get(base+'/'+encodeURIComponent(meta.id)+'?'+q);
    // Graph search lowercases addresses while a direct read retains display casing.
    const address=r=>r?.emailAddress?.address?.toLowerCase();
    const recipients=items=>(items||[]).map(address);
    if(m.isDraft!==false||['id','internetMessageId','subject','conversationId','receivedDateTime'].some(k=>m[k]!==meta[k])||
      address(m.from)!==address(meta.from)||address(m.sender)!==address(meta.sender)||
      ['replyTo','toRecipients','ccRecipients'].some(k=>JSON.stringify(recipients(m[k]))!==JSON.stringify(recipients(meta[k])))||
      !Array.isArray(m.internetMessageHeaders))return false;
    const values=name=>m.internetMessageHeaders.filter(h=>h.name?.toLowerCase()===name).map(h=>String(h.value||'').trim());
    return !values('auto-submitted').some(v=>!/^no(?:;|$)/i.test(v))&&
      !values('precedence').some(v=>/^(bulk|list|junk)$/i.test(v))&&
      !values('authentication-results').some(v=>/\b(?:dmarc|compauth)\s*=\s*fail\b/i.test(v))&&
      !values('x-autoreply').length&&!values('x-autorespond').length;
  }
  async function bookingPage(page,number,assigned,since,prior=[],driverEmail=''){
    if(page.incomplete)return {mode:'broker',reason:'incomplete_mailbox'};
    return resolveBooking(page.value,number,assigned.toLowerCase(),since,async meta=>{
      const m=await get(base+'/'+encodeURIComponent(meta.id)+'?'+new URLSearchParams({'$select':threadFields+',uniqueBody'}),true);
      if(m.id!==meta.id||m.isDraft!==false||m.subject!==meta.subject||m.internetMessageId!==meta.internetMessageId||
        m.from?.emailAddress?.address!==meta.from?.emailAddress?.address||
        m.uniqueBody?.contentType?.toLowerCase()!=='text'||typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000)
        throw Error('booking_changed');
      return m.uniqueBody.content;
    },prior,driverEmail,verifyExchange);
  }
  async function booking(context){
    const {loadNumber,brokerEmail,notBefore,priorArrivals,driverEmail}=context;
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const primary=await subjectHeaders(loadNumber,threadFields,true);
    const alias=approvedOrderAlias(loadNumber,brokerEmail,context.mailAlias);
    // Only database-approved, unique Triple T order numbers. Do not relax
    // subjectMatches globally (billing, other brokers and tracking share it).
    if(!alias)
      return bookingPage(primary,loadNumber,brokerEmail,notBefore,priorArrivals,driverEmail);
    const operational=page=>({...page,value:page.value.filter(m=>
      m.from?.emailAddress?.address?.toLowerCase()!=='chaintracking@triplettransport.com')});
    const full=await bookingPage(operational(primary),loadNumber,brokerEmail,notBefore,priorArrivals,driverEmail);
    if(primary.incomplete)return full;
    const short=await bookingPage(operational(await subjectHeaders(alias,threadFields,true)),
      alias,brokerEmail,notBefore,[],driverEmail);
    const people=t=>[...t.to,...t.cc];
    if(full.reason&&full.reason!=='no_matching_thread')return full;
    if(short.reason&&short.reason!=='no_matching_thread')return short;
    if(short.thread?.source!=='active_exchange'||!aliasTeamMatches(loadNumber,people(short.thread)))
      return full.thread&&short.thread?{mode:'broker',reason:'ambiguous_thread'}:full;
    if(!full.thread)return short;
    // Do not splice an old team into a new conversation via an alias.
    const [latest,previous]=Date.parse(full.thread.receivedAt)>=Date.parse(short.thread.receivedAt)
      ?[full,short]:[short,full];
    if(people(previous.thread).some(a=>a!==driverEmail&&!people(latest.thread).includes(a)))
      return {mode:'broker',reason:'ambiguous_thread'};
    return latest;
  }
  async function originalContact(file,number){
    if(!validLoadNumber(number)||!file.messageId||/[\s/]/.test(file.messageId)||file.messageId==='.'||file.messageId==='..')return '';
    const m=await get(base+'/'+encodeURIComponent(file.messageId)+'?'+new URLSearchParams({'$select':threadFields}));
    return m.id===file.messageId&&m.hasAttachments===true?rateContact(m,number):'';
  }
  async function threadOptions(loadNumber,brokerEmail,notBefore){
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const page=await subjectHeaders(loadNumber,threadFields,true);
    const candidates=[];
    for(const message of page.value){
      if(notBefore&&(!Number.isFinite(Date.parse(notBefore))||Date.parse(message.receivedDateTime)<Date.parse(notBefore)))continue;
      const thread=threadFromMessage(message,loadNumber,brokerEmail);
      if(thread)candidates.push({...thread,key:await threadKey(thread),receivedAt:message.receivedDateTime||'',webLink:safeOutlookLink(message.webLink)});
    }
    return {candidates,incomplete:page.incomplete};
  }
  async function thread(messageId,loadNumber,brokerEmail,expectedKey){
    if(typeof messageId!=='string'||!messageId||messageId.length>2048||!/^[a-f0-9]{64}$/.test(expectedKey||''))throw Error('invalid_thread');
    const m=await get(base+'/'+encodeURIComponent(messageId)+'?'+new URLSearchParams({'$select':threadFields}));
    const candidate=threadFromMessage(m,loadNumber,brokerEmail);
    if(!candidate||await threadKey(candidate)!==expectedKey)throw Error('thread_changed');
    return candidate;
  }
  async function firstlineWindow(from,to){
    if(!Number.isFinite(Date.parse(from))||!Number.isFinite(Date.parse(to))||Date.parse(from)>Date.parse(to))throw Error('firstline_window');
    const q=new URLSearchParams({'$filter':'receivedDateTime ge '+from+' and receivedDateTime le '+to+" and from/emailAddress/address eq '"+FIRSTLINE_RECEIPT_SENDER+"'",
      '$orderby':'receivedDateTime asc','$select':fields+',sender,toRecipients','$top':'100'});
    let url=base+'?'+q;const seen=new Set(),messages=new Map();
    for(let n=0;n<5&&url;n++){
      if(seen.has(url)||validUrl(url).pathname!=='/v1.0/me/messages')throw Error('firstline_pagination');
      seen.add(url);const page=await get(url);
      if(!Array.isArray(page.value)||page.value.length>100)throw Error('firstline_response');
      for(const m of page.value){
        const item=firstlineMetadata(m);
        if(item&&Date.parse(item.receivedAt)>=Date.parse(from)&&Date.parse(item.receivedAt)<=Date.parse(to))messages.set(item.messageId,item);
      }
      url=page['@odata.nextLink']||'';
    }
    if(url)throw Error('firstline_window_incomplete');
    return [...messages.values()];
  }
  async function firstlineSource(item){
    if(typeof item?.messageId!=='string'||!item.messageId||item.messageId.length>2048||/[\s\x00-\x1f]/.test(item.messageId))throw Error('firstline_source_id');
    const p=new URLSearchParams({'$select':fields+',sender,toRecipients,uniqueBody,internetMessageId,internetMessageHeaders,webLink'});
    const m=await get(base+'/'+encodeURIComponent(item.messageId)+'?'+p,true);
    const evidence=firstlineEvidence(m,item);
    if(!evidence||item.verifySubmission!==true)return evidence;
    // A missing or temporarily unavailable CC copy must not erase the receipt.
    const submission=await firstlineSubmission(evidence,m.toRecipients[0],{token,request}).catch(()=>null);
    return {...evidence,submission};
  }
  return {booking,originalContact,recent,recentScan,pickupSource,operationalSource,verifyFollowup,requirements,threadOptions,thread,firstlineWindow,firstlineSource};
}
