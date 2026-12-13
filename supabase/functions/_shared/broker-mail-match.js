export function brokerScope(email){
  const value=String(email??'').trim().toLowerCase();
  if(!/^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value))return '';
  const domain=value.split('@').at(-1);
  return /^(?:gmail\.com|outlook\.com|hotmail\.com|live\.com|yahoo\.com|aol\.com|icloud\.com|msn\.com|proton(?:mail)?\.com)$/.test(domain)?value:domain;
}
export function senderMatches(email,assignedEmail){
  const scope=brokerScope(assignedEmail),candidate=String(email??'').trim().toLowerCase();
  return Boolean(scope&&brokerScope(candidate)===scope);
}
export function validLoadNumber(value){return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/.test(value);}
export function subjectMatches(subject,loadNumber){
  if(!validLoadNumber(loadNumber))return false;
  const escaped=loadNumber.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
  return new RegExp('(?:^|[^A-Za-z0-9._/-])'+escaped+'(?=$|[^A-Za-z0-9._/-])','i').test(String(subject??''));
}

export const officeMailbox='nartaexpress@hotmail.com';
const clean=(value,max)=>String(value??'').slice(0,max);
export function identifyBrokerMail(messages,loads){
  const out=[],seen=new Set();
  for(const m of messages||[]){
    const sender=clean(m.from?.emailAddress?.address,320).toLowerCase();
    if(!m.id||m.id.length>2048||m.isDraft||!sender||sender===officeMailbox||!Number.isFinite(Date.parse(m.receivedDateTime)))continue;
    const possible=loads.filter(l=>subjectMatches(m.subject,l.number));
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
  async function recent(from,to,loads){
    const params=new URLSearchParams({'$filter':'receivedDateTime ge '+from+' and receivedDateTime le '+to,
      '$orderby':'receivedDateTime asc','$select':fields,'$top':'100'});
    let url=base+'?'+params;const seen=new Set(),matches=[];
    for(let n=0;n<10&&url;n++){
      if(seen.has(url))throw Error('graph_pagination');
      seen.add(url);
      const p=await get(url);
      if(!Array.isArray(p.value))throw Error('graph_response');
      matches.push(...identifyBrokerMail(p.value,loads));
      url=p['@odata.nextLink']||'';
      if(url&&validUrl(url).pathname!=='/v1.0/me/messages')throw Error('graph_pagination');
    }
    if(url)throw Error('graph_window_incomplete');
    return [...new Map(matches.map(m=>[m.loadId+'\0'+m.messageId,m])).values()];
  }
  async function requirements(loadNumber,brokerEmail){
    if(!validLoadNumber(loadNumber)||!brokerScope(brokerEmail))throw Error('load_identity');
    const q=new URLSearchParams({'$search':'"subject:'+loadNumber+'"','$select':fields+',webLink','$top':'40'});
    const page=await get(base+'?'+q);
    if(!Array.isArray(page.value))throw Error('graph_response');
    let incomplete=Boolean(page['@odata.nextLink'])||page.value.length>=40;
    const exact=page.value.filter(m=>!m.isDraft&&subjectMatches(m.subject,loadNumber)&&m.from?.emailAddress?.address?.toLowerCase()!==officeMailbox);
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
    return {sources,incomplete,unmatchedSenders:unmatchedMessages.length,unmatchedMessages,searchScope:'Exact load number in subject and matching broker sender'};
  }
  return {recent,requirements};
}
