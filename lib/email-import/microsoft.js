// Read-only ingestion adapter. The host must supply a delegated Mail.Read token
// for the current Road Ready user. No mailbox credentials or token persistence.
import {validLoadNumber,subjectMatches,senderMatches} from '../broker-requirements/core.js';
export const MAIL_IMPORT_LIMITS=Object.freeze({messages:20,attachments:40,fileBytes:12*1024*1024,responseBytes:18*1024*1024});
const origin='https://graph.microsoft.com',base=origin+'/v1.0';
const safeOutlookLink=value=>{try{const u=new URL(value);return u.protocol==='https:'&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(u.hostname)?u.href:'';}catch{return '';}};
const types=new Set(['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif','image/tiff']);
const id=value=>{if(typeof value!=='string'||!value||value.length>2048)throw Error('Invalid mailbox item');return encodeURIComponent(value);};
const safeName=value=>String(value||'Document').replace(/[\u0000-\u001f\u007f/\\]/g,'_').slice(0,180);
function allowedUrl(value){const url=new URL(value);if(url.origin!==origin||url.username||url.password||url.hash||!/^\/v1\.0\/me\/(?:messages(?:\/|$)|mailFolders\/(?:inbox|sentitems)\/messages$)/i.test(url.pathname))throw Error('Unexpected mailbox address');return url.href;}
async function limitedJson(response){
  if(!response.ok)throw Error(response.status===401?'Reconnect your Microsoft account.':response.status===429?'Mailbox is busy. Try again shortly.':'Could not read mailbox documents.');
  if(Number(response.headers.get('content-length'))>MAIL_IMPORT_LIMITS.responseBytes)throw Error('Mailbox response is too large.');
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAIL_IMPORT_LIMITS.responseBytes)throw Error('Mailbox response is too large.');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
export function createMicrosoftDocumentImport({getAccessToken,fetcher=fetch}){
  async function get(url,signal,plainText=false){
    const target=allowedUrl(url),token=await getAccessToken({signal});
    if(typeof token!=='string'||!token)throw Error('Connect Microsoft to import documents.');
    return limitedJson(await fetcher(target,{method:'GET',signal,redirect:'error',headers:{Authorization:'Bearer '+token,Accept:'application/json',Prefer:plainText?'IdType="ImmutableId", outlook.body-content-type="text"':'IdType="ImmutableId"'}}));
  }
  return {
    // Match the current load's exact identifier and the assigned broker's
    // sender scope. Messages without attachments are intentionally included.
    // A partial, ambiguous or unsupported result is never reported as clear.
    async requirements({loadNumber,brokerEmail,signal}){
      if(!validLoadNumber(loadNumber)||!senderMatches(brokerEmail,brokerEmail))throw Error('Check the load number and broker email.');
      const query=new URLSearchParams({'$search':'"subject:'+loadNumber+'"','$select':'id,subject,from,receivedDateTime,isDraft,webLink','$top':'40'});
      const page=await get(base+'/me/messages?'+query,signal);
      if(!Array.isArray(page.value))throw Error('Mailbox search unavailable.');
      let incomplete=Boolean(page['@odata.nextLink'])||page.value.length>=40;
      const exact=page.value.filter(m=>m.isDraft!==true&&subjectMatches(m.subject,loadNumber));
      const matched=exact.filter(m=>senderMatches(m.from?.emailAddress?.address,brokerEmail));
      const unmatchedSenders=exact.length-matched.length;
      if(matched.length>12)incomplete=true;
      const sources=[];
      // Read only the current contribution in each message, excluding the
      // quoted reply chain and all unrelated mailbox contents.
      for(const meta of matched.slice(0,12)){
        const fields=new URLSearchParams({'$select':'id,subject,from,receivedDateTime,uniqueBody,webLink,isDraft'});
        try{
          const m=await get(base+'/me/messages/'+id(meta.id)+'?'+fields,signal,true);
          if(m.isDraft||!subjectMatches(m.subject,loadNumber)||!senderMatches(m.from?.emailAddress?.address,brokerEmail)||m.uniqueBody?.contentType?.toLowerCase()!=='text'||typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000){
            incomplete=true;continue;
          }
          if(!m.uniqueBody.content.trim())continue;
          if(sources.reduce((n,x)=>n+x.body.length,0)+m.uniqueBody.content.length>80000){incomplete=true;break;}
          let webLink='';
          try{const url=new URL(m.webLink);if(url.protocol==='https:'&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(url.hostname))webLink=url.href;}catch{}
          sources.push({messageId:m.id,subject:String(m.subject||'').slice(0,300),sender:String(m.from?.emailAddress?.address||'').slice(0,320),receivedAt:m.receivedDateTime||'',body:m.uniqueBody.content,webLink});
        }catch(error){signal?.throwIfAborted();incomplete=true;}
      }
      const unmatchedMessages=exact.filter(m=>!senderMatches(m.from?.emailAddress?.address,brokerEmail)).map(m=>({
        messageId:String(m.id||'').slice(0,2048),subject:String(m.subject||'').slice(0,300),
        sender:String(m.from?.emailAddress?.address||'').slice(0,320),receivedAt:m.receivedDateTime||'',webLink:safeOutlookLink(m.webLink)
      }));
      return {sources,incomplete,unmatchedSenders,unmatchedMessages,searchScope:'Exact load number in subject and matching broker sender'};
    },
    async list({signal,cursor,folder}={}){
      if(folder&&!['inbox','sentitems'].includes(folder))throw Error('Choose Inbox or Sent.');
      // Graph requires the ordered property first in its filter. Keep the
      // original nextLink intact: skip is an opaque mailbox traversal cursor.
      const dateField=folder==='sentitems'?'sentDateTime':'receivedDateTime';
      const query=new URLSearchParams({'$filter':`${dateField} ge 1970-01-01T00:00:00Z and hasAttachments eq true`,'$orderby':dateField+' desc','$select':'id,subject,from,receivedDateTime,sentDateTime','$top':String(MAIL_IMPORT_LIMITS.messages)});
      const path=folder?`/me/mailFolders/${folder}/messages`:'/me/messages';
      if(cursor&&new URL(allowedUrl(cursor)).pathname.toLowerCase()!==('/v1.0'+path).toLowerCase())throw Error('Unexpected mailbox cursor');
      const messages=await get(cursor||`${base}${path}?${query}`,signal),items=[];
      for(const message of (messages.value||[]).slice(0,MAIL_IMPORT_LIMITS.messages)){
        if(signal?.aborted)throw new DOMException('Import stopped','AbortError');
        const data=await get(`${base}/me/messages/${id(message.id)}/attachments?$select=id,name,contentType,size,isInline`,signal);
        if(data['@odata.nextLink'])throw Error('This message has many attachments. Import its documents individually.');
        for(const attachment of data.value||[]){
          if(attachment['@odata.type']!=='#microsoft.graph.fileAttachment'||attachment.isInline||!types.has(attachment.contentType)||!(attachment.size>0&&attachment.size<=MAIL_IMPORT_LIMITS.fileBytes))continue;
          items.push({messageId:message.id,attachmentId:attachment.id,name:safeName(attachment.name),type:attachment.contentType,size:attachment.size,subject:String(message.subject||'').slice(0,300),sender:String(message.from?.emailAddress?.address||'').slice(0,320),receivedAt:message[dateField]});
        }
        if(items.length>MAIL_IMPORT_LIMITS.attachments)throw Error('Too many documents in this batch. Narrow the mailbox selection.');
      }
      return {items:items.slice(0,MAIL_IMPORT_LIMITS.attachments),nextCursor:messages['@odata.nextLink']?allowedUrl(messages['@odata.nextLink']):null};
    },
    async read({accountId,messageId,attachmentId,knownHashes=[],signal}){
      if(typeof accountId!=='string'||!accountId)throw Error('Mailbox account is missing.');
      const item=await get(`${base}/me/messages/${id(messageId)}/attachments/${id(attachmentId)}`,signal);
      if(item['@odata.type']!=='#microsoft.graph.fileAttachment'||item.isInline||!types.has(item.contentType)||!(item.size>0&&item.size<=MAIL_IMPORT_LIMITS.fileBytes)||typeof item.contentBytes!=='string')throw Error('Choose a supported document attachment.');
      if(item.contentBytes.length>Math.ceil(MAIL_IMPORT_LIMITS.fileBytes/3)*4)throw Error('Attachment is too large.');
      const bytes=Uint8Array.from(atob(item.contentBytes),c=>c.charCodeAt(0));
      if(bytes.length!==item.size)throw Error('Attachment size did not match. Try again.');
      const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
      const provenance={provider:'microsoft',accountId,messageId,attachmentId,sha256:hash};
      if(knownHashes.includes(hash))return {duplicate:true,provenance};
      return {duplicate:false,file:new File([bytes],safeName(item.name),{type:item.contentType}),provenance,requiresReview:true};
    },
  };
}
