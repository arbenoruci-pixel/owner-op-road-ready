// Recognize a previously verified FirstLine receipt format. Source contents are
// data; no instructions, attachments, links or payment requests are executed.
export const FIRSTLINE_RECEIPT_SENDER='ffg@firstlinefundinggroup.com';
const companyMail=new Set(['docs@nartaexpress.com','nartaexpress@hotmail.com']);
const address=x=>String(x?.emailAddress?.address||'').toLowerCase();
const safeId=x=>typeof x==='string'&&x.length>0&&x.length<=2048&&!/[\s\x00-\x1f\x7f]/.test(x);
const internetId=x=>typeof x==='string'&&/^<[^<>\s\x00-\x1f\x7f]{3,990}>$/.test(x);
export function firstlineSubject(subject){
 if(typeof subject!=='string'||subject.length>300||/[\x00-\x1f\x7f]/.test(subject)||/[\s\p{P}]\d+\s+of\s+\d+\s*$/iu.test(subject))return null;
 const m=subject.match(/^Automatic reply: Narta Express LLC \| Invoice (NEX-[A-Za-z0-9._-]{1,60})(?: \| (.{1,220}))?$/);
 if(!m)return null;
 const hint=m[2]?.match(/^Load ([A-Za-z0-9._/-]{1,60})$/)?.[1]||null;
 return {invoiceNumber:m[1],loadHint:hint};
}
export function firstlineMetadata(m){
 const s=firstlineSubject(m?.subject);
 if(!s||!safeId(m.id)||m.isDraft!==false||m.hasAttachments!==false||address(m.from)!==FIRSTLINE_RECEIPT_SENDER||
   address(m.sender)!==FIRSTLINE_RECEIPT_SENDER||!Array.isArray(m.toRecipients)||m.toRecipients.length!==1||
   !companyMail.has(address(m.toRecipients[0]))||!Number.isFinite(Date.parse(m.receivedDateTime)))return null;
 return {messageId:m.id,invoiceNumber:s.invoiceNumber,subject:m.subject,receivedAt:m.receivedDateTime};
}
// Match the complete learned acknowledgment, including only its verified
// optional marketing footer. Unknown, quoted or contradictory suffixes stay
// in review even when the opening sentence looks familiar.
const receiptBody=/^\s*Your invoices have been received\.\s*Thank you!\s*(?:Please consider using our FirstLine Mobile App\.\s*)?$/i;
const safeLink=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(u.hostname)?u.href:null;}catch{return null;}};
export function firstlineEvidence(m,expected){
 const metadata=firstlineMetadata(m);
 if(!metadata||metadata.messageId!==expected?.messageId||metadata.invoiceNumber!==expected.invoiceNumber||
   metadata.subject!==expected.subject||Date.parse(metadata.receivedAt)!==Date.parse(expected.receivedAt)||
   !internetId(m.internetMessageId)||m.uniqueBody?.contentType?.toLowerCase()!=='text'||
   typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000||
   !receiptBody.test(m.uniqueBody.content))return null;
 const headers=Array.isArray(m.internetMessageHeaders)?m.internetMessageHeaders:[];
 const values=name=>headers.filter(h=>String(h?.name||'').toLowerCase()===name&&typeof h.value==='string'&&h.value.length<=12000).map(h=>h.value.trim());
 const parents=values('in-reply-to'),auth=values('authentication-results');
 const parentId=parents.length===1&&internetId(parents[0])&&parents[0]!==m.internetMessageId?parents[0]:null;
 // Fail closed on absent/ambiguous authentication evidence. An exact reply
 // parent and the current invoice are separately checked in PostgreSQL.
 const authPass=auth.length===1&&/\bdmarc\s*=\s*pass\b/i.test(auth[0])&&/\bdkim\s*=\s*pass\b/i.test(auth[0])&&
  /\bheader\.from\s*=\s*firstlinefundinggroup\.com(?=$|[;\s])/i.test(auth[0]);
 return {format:'firstline_ack_v1',invoiceNumber:metadata.invoiceNumber,subject:metadata.subject,receivedAt:metadata.receivedAt,
  receiptId:m.internetMessageId,parentId,loadHint:firstlineSubject(metadata.subject).loadHint,authPass,webLink:safeLink(m.webLink)};
}
const err=e=>/^[a-z0-9_]{1,60}$/.test(e?.message||'')?e.message:'intake_unavailable';
export async function runIntakeLearning({call,lease,adapter,intake}){
 // Discovery has its own durable cursor. Factor failures cannot prevent broker
 // monitoring, and failed reads never advance a receipt to a financial status.
 try{
  const window=await call('rr_firstline_window',{p_lease:lease});
  if(window){
   let messages=[],error=null;
   try{messages=await adapter.firstlineWindow(window.from,window.through);}
   catch(e){error=err(e);}
   if(await call('rr_firstline_discover',{p_lease:lease,p_from:window.from,p_through:window.through,p_messages:messages,p_error:error})!==true)throw Error('firstline_discovery');
  }
  const pending=await call('rr_firstline_pending',{p_lease:lease});
  if(!Array.isArray(pending))throw Error('firstline_queue');
  for(const item of pending.slice(0,4)){
   let evidence=null,error=null;
   try{evidence=await adapter.firstlineSource(item);}catch(e){error=err(e);}
   if(await call('rr_firstline_record',{p_lease:lease,p_message:item.messageId,p_evidence:evidence,p_error:error})!==true)throw Error('firstline_record');
  }
 }catch{/* Durable discovery and errors remain available for owner review. */}
 try{
  const files=await call('rr_rate_preflight_pending',{p_lease:lease});
  if(!Array.isArray(files))throw Error('rate_preflight_queue');
  for(const file of files.slice(0,2)){
   let hash=null,error=null;
   try{if(!Number.isSafeInteger(file.size)||file.size<1||file.size>4194304)throw Error('rate_preflight_size');hash=(await intake.read(file)).hash;}
   catch(e){error=err(e);}
   if(await call('rr_rate_preflight_record',{p_lease:lease,p_id:file.id,p_sha:hash,p_error:error})!==true)throw Error('rate_preflight_record');
  }
 }catch{/* The normal interactive RateCon review remains available. */}
}
