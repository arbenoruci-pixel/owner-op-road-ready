// Read-only, deterministic email intake. A candidate is never a booked load.
// Keep originals in Outlook until an office user opens the review. No AI calls.
import {boundedBytes} from './original-mail-attachment.js';

export const RATE_PDF_LIMIT=12*1024*1024;
const own=new Set(['nartaexpress@hotmail.com','docs@nartaexpress.com']);
const strong=/\b(?:rate[\s_-]*(?:confirmation|con\b|confirm\b|agreement)|carrier[\s_-]+(?:rate|confirmation|tender)|load[\s_-]+(?:tender|confirmation)|dispatch[\s_-]+confirmation)\b/i;
const generic=/\b(?:load|order|shipment|trip|rc)\s*(?:#|no\.?|number|id|:)?\s*[a-z0-9._/-]*\d/i;
const other=/\b(?:undeliverable|delivery status notification|invoice|remittance|payment|settlement|fuel receipt|proof of delivery|signed pod|pickup documents|tracking update)\b/i;
const clean=(v,n)=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,n):'';
const address=v=>clean(v?.emailAddress?.address,320).toLowerCase();
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=2048&&!/[\s\x00-\x1f\x7f]/.test(v);
export function rateCandidate(m){
  if(!m||m.isDraft||m.hasAttachments!==true||!safeId(m.id)||!Number.isFinite(Date.parse(m.receivedDateTime)))return null;
  const sender=address(m.from),subject=clean(m.subject,300);
  if(!sender||own.has(sender)||/^(?:postmaster|mailer-daemon)@/i.test(sender)||!subject)return null;
  if(![...(m.toRecipients||[]),...(m.ccRecipients||[])].some(r=>own.has(address(r))))return null;
  // Exclude bounces and routine billing documents even when they quote a tender.
  if(other.test(subject))return null;
  const mode=strong.test(subject)?'strong':generic.test(subject)?'filename':null;
  if(!mode)return null;
  return {messageId:m.id,subject,sender,receivedAt:m.receivedDateTime,mode};
}
export function ratePdfEntries(attachments,mode){
  if(!Array.isArray(attachments)||!['strong','filename'].includes(mode))throw Error('invalid_rate_attachments');
  const result=[],seen=new Set();
  for(const a of attachments){
    const name=clean(a?.name,255);
    if(!a||a['@odata.type']!=='#microsoft.graph.fileAttachment'||a.isInline!==false||
      !safeId(a.id)||seen.has(a.id)||!name||/[\/\\]/.test(name)||!/\.pdf$/i.test(name)||
      !['application/pdf','application/octet-stream'].includes(String(a.contentType).toLowerCase())||
      !Number.isSafeInteger(a.size)||a.size<1||a.size>RATE_PDF_LIMIT)continue;
    if(other.test(name)&&!strong.test(name))continue;
    if(mode==='filename'&&!strong.test(name)&&!/\b(?:rc|rate)[\s_#-]*[a-z0-9]*\d/i.test(name))continue;
    seen.add(a.id);result.push({attachmentId:a.id,name,size:a.size});
  }
  return result;
}
const base='https://graph.microsoft.com/v1.0/me/messages';
const encodeId=id=>{if(!safeId(id))throw Error('invalid_mail_identity');return encodeURIComponent(id);};
export function createRateMailIntake({token,request}){
  const headers={Authorization:'Bearer '+token,Prefer:'IdType="ImmutableId"'};
  async function get(url){
    const res=await request(url,{method:'GET',headers,redirect:'error'});
    if(!res.ok)throw Error(res.status===429?'graph_throttled':'rate_mail_unavailable');
    return res;
  }
  async function list(message){
    const root=base+'/'+encodeId(message.messageId)+'/attachments';
    let url=root+'?'+new URLSearchParams({'$select':'id,name,contentType,size,isInline','$top':'40'});
    const entries=[],seen=new Set();
    for(let i=0;url&&i<3;i++){
      const u=new URL(url);
      if(u.origin!=='https://graph.microsoft.com'||u.pathname!==new URL(root).pathname||u.username||u.password||u.hash||seen.has(url))throw Error('rate_mail_pagination');
      seen.add(url);
      const r=await get(url);
      const data=JSON.parse(new TextDecoder().decode(await boundedBytes(r.body,2*1024*1024)));
      if(!Array.isArray(data.value))throw Error('rate_mail_response');
      entries.push(...data.value);
      url=data['@odata.nextLink']||'';
    }
    if(url)throw Error('rate_mail_pagination');
    return ratePdfEntries(entries,message.mode);
  }
  async function read(file){
    if(!Number.isSafeInteger(file.size)||file.size<1||file.size>RATE_PDF_LIMIT)throw Error('rate_mail_size');
    const path=base+'/'+encodeId(file.messageId)+'/attachments/'+encodeId(file.attachmentId);
    const r=await get(path+'/$value');
    const bytes=await boundedBytes(r.body,file.size);
    const text=new TextDecoder();
    if(bytes.length!==file.size||text.decode(bytes.slice(0,5))!=='%PDF-'||
      !text.decode(bytes.slice(-1024)).replace(/[\s\0]+$/g,'').endsWith('%%EOF'))throw Error('rate_mail_invalid_pdf');
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    return {bytes,hash};
  }
  return {list,read};
}
