import {brokerScope,senderMatches,validLoadNumber,subjectMatches} from './broker-identity.js';
export {brokerScope,senderMatches,validLoadNumber,subjectMatches};
import {threadFromMessage,threadKey,chooseAutomaticThread} from './broker-thread.js';
import {rateCandidate} from './rate-mail-intake.js';
import {FIRSTLINE_RECEIPT_SENDER,firstlineMetadata,firstlineEvidence,firstlineSubmission,isFirstlineMail} from './intake-learning.js';
export const officeMailbox='nartaexpress@hotmail.com';
const clean=(value,max)=>String(value??'').slice(0,max);
export function identifyBrokerMail(messages,loads){
  const out=[],seen=new Set();
  for(const m of messages||[]){
    const sender=clean(m.from?.emailAddress?.address,320).toLowerCase();
    if(!m.id||m.id.length>2048||m.isDraft||!sender||sender===officeMailbox||!Number.isFinite(Date.parse(m.receivedDateTime)))continue;
    // Factor replies and our own invoice CCs belong only in deterministic intake.
    if(isFirstlineMail(sender,m.subject))continue;
    const trustedTracking=sender==='noreply@truckertools.com'&&/\bload track\b/i.test(m.subject||'');
    const trackingNumbers=trustedTracking?[...String(m.bodyPreview||'').matchAll(/\bload\s*(?:number\s*[:#]?|#)?\s*([a-z0-9-]{3,30})\b/gi)].map(x=>x[1].toLowerCase()).filter(x=>/\d/.test(x)):[];
    const possible=loads.filter(l=>subjectMatches(m.subject,l.number)||trackingNumbers.includes(String(l.number).toLowerCase()));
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
  async function recentScan(from,to,loads){
    const params=new URLSearchParams({'$filter':'receivedDateTime ge '+from+' and receivedDateTime le '+to,
      '$orderby':'receivedDateTime asc','$select':fields+',toRecipients,ccRecipients,bodyPreview','$top':'100'});
    let url=base+'?'+params;const seen=new Set(),matches=[],rateMessages=[];
    for(let n=0;n<10&&url;n++){
      if(seen.has(url))throw Error('graph_pagination');
      seen.add(url);
      const p=await get(url);
      if(!Array.isArray(p.value))throw Error('graph_response');
      matches.push(...identifyBrokerMail(p.value,loads));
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
    const p=new URLSearchParams({'$select':fields+',uniqueBody,bodyPreview'});
    const m=await get(base+'/'+encodeURIComponent(item.messageId)+'?'+p,true);
    const sender=String(m.from?.emailAddress?.address||'').toLowerCase();
    if(m.isDraft||m.id!==item.messageId||sender!==String(item.sender).toLowerCase()||
       m.uniqueBody?.contentType?.toLowerCase()!=='text'||typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000)throw Error('operational_source');
    const matched=identifyBrokerMail([m],[{id:item.loadId,number:item.loadNumber,brokerEmail:item.brokerEmail}])[0];
    if(!matched||(!matched.senderMatched&&sender!=='noreply@truckertools.com'))throw Error('operational_identity');
    return m.uniqueBody.content;
  }
  async function requirements(loadNumber,brokerEmail,{includeRoute=false}={}){
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const q=new URLSearchParams({'$search':'"subject:'+loadNumber+'"','$select':includeRoute?threadFields:fields+',webLink','$top':'40'});
    const page=await get(base+'?'+q);
    if(!Array.isArray(page.value))throw Error('graph_response');
    let incomplete=Boolean(page['@odata.nextLink'])||page.value.length>=40;
    const routeCandidate=includeRoute?chooseAutomaticThread({incomplete,candidates:page.value
      .filter(message=>Date.parse(message.receivedDateTime)>=Date.now()-7*86400000)
      .map(message=>threadFromMessage(message,loadNumber,brokerEmail)).filter(Boolean)}):undefined;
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
  const threadFields=fields+',internetMessageId,conversationId,replyTo,toRecipients,ccRecipients,webLink';
  async function threadOptions(loadNumber,brokerEmail,notBefore){
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const q=new URLSearchParams({'$search':'"subject:'+loadNumber+'"','$select':threadFields,'$top':'40'});
    const page=await get(base+'?'+q);
    if(!Array.isArray(page.value))throw Error('graph_response');
    const candidates=[];
    for(const message of page.value){
      if(notBefore&&(!Number.isFinite(Date.parse(notBefore))||Date.parse(message.receivedDateTime)<Date.parse(notBefore)))continue;
      const thread=threadFromMessage(message,loadNumber,brokerEmail);
      if(thread)candidates.push({...thread,key:await threadKey(thread),receivedAt:message.receivedDateTime||'',webLink:safeOutlookLink(message.webLink)});
    }
    return {candidates,incomplete:Boolean(page['@odata.nextLink'])||page.value.length>=40};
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
  return {recent,recentScan,operationalSource,requirements,threadOptions,thread,firstlineWindow,firstlineSource};
}
