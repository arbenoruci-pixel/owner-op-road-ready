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
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=2048&&v!=='.'&&v!=='..'&&!/[\s\x00-\x1f\x7f]/.test(v);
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
    // An underscore is a word character in JS. Treat it like a space for
    // classification only, keeping the original name for attachment checks.
    const label=name.replace(/_+/g,' ');
    if(other.test(label)&&!strong.test(label))continue;
    if(mode==='filename'&&!strong.test(label)&&!/\b(?:rc|rate)[\s#-]*[a-z0-9]*\d/i.test(label))continue;
    seen.add(a.id);result.push({attachmentId:a.id,name,size:a.size});
  }
  return result;
}
const base='https://graph.microsoft.com/v1.0/me/messages';
const encodeId=id=>{if(!safeId(id))throw Error('invalid_mail_identity');return encodeURIComponent(id);};

// Outlook may count attachment metadata in the reported size. For a shorter
// stream, require an intact final cross-reference and an independent copy of
// the very same attachment. A PDF cut off at a previous revision may itself
// have a valid EOF, so inspecting the trailer alone is insufficient.
function validCrossReference(bytes,tail){
  const pointer=tail.match(/startxref\s+(\d{1,12})\s+%%EOF$/);
  if(!pointer)return false;
  const offset=Number(pointer[1]);
  if(offset<8||offset>=bytes.length)return false;
  const section=new TextDecoder().decode(bytes.subarray(offset,offset+4096));
  return /^xref\s+\d+\s+\d+\s/.test(section)||
    (/^\d+\s+\d+\s+obj\s*<</.test(section)&&/\/Type\s*\/XRef\b/.test(section.split('stream',1)[0]));
}

function sameContent(encoded,bytes){
  if(typeof encoded!=='string'||encoded.length!==4*Math.ceil(bytes.length/3))return false;
  // Chunk boundaries are multiples of three to avoid intermediate padding.
  for(let i=0;i<bytes.length;i+=24576){
    const block=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
    if(!encoded.startsWith(block,i/3*4))return false;
  }
  return true;
}

async function completeBody(response,limit){
  if(response.status!==200||response.headers.has('content-range'))throw Error('rate_mail_incomplete');
  const length=response.headers.get('content-length');
  let bytes;
  try{bytes=await boundedBytes(response.body,limit);}
  catch(e){throw Error(e?.message==='Content too large'?'rate_mail_size':'rate_mail_incomplete');}
  // Fetch transparently decodes compressed bodies. The header describes the
  // wire representation in that case, so compare only uncompressed lengths.
  if(length!==null&&!response.headers.has('content-encoding')&&Number(length)!==bytes.length)throw Error('rate_mail_incomplete');
  return bytes;
}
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
    const bytes=await completeBody(r,file.size);
    const text=new TextDecoder();
    const tail=text.decode(bytes.slice(-1024)).replace(/[\s\0]+$/g,'');
    if(text.decode(bytes.slice(0,5))!=='%PDF-'||!tail.endsWith('%%EOF'))throw Error('rate_mail_invalid_pdf');
    if(bytes.length!==file.size){
      if(!validCrossReference(bytes,tail))throw Error('rate_mail_invalid_pdf');
      // The fileAttachment representation includes the ID, name, type,
      // metadata size and base64 payload in one response. Compare all bytes
      // before returning a digest, without modifying the stored metadata.
      const original=await completeBody(await get(path),4*Math.ceil(bytes.length/3)+65536);
      let copy;
      try{copy=JSON.parse(text.decode(original));}catch{throw Error('rate_mail_incomplete');}
      const [info]=ratePdfEntries([copy],'strong');
      if(!info||info.attachmentId!==file.attachmentId||info.name!==file.name||
        info.size!==file.size||!sameContent(copy.contentBytes,bytes))throw Error('rate_mail_changed');
    }
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    return {bytes,hash};
  }
  return {list,read};
}
