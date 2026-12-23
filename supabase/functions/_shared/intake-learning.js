import {boundedBytes} from './original-mail-attachment.js';

// Recognize a previously verified FirstLine receipt format. Source contents are
// data; no instructions, attachments, links or payment requests are executed.
export const FIRSTLINE_RECEIPT_SENDER='ffg@firstlinefundinggroup.com';
const docs='docs@nartaexpress.com',office='nartaexpress@hotmail.com';
const companyMail=new Set([docs,office]);
export function isFirstlineMail(sender,subject){
 return sender===FIRSTLINE_RECEIPT_SENDER||
  (sender===docs&&/^Narta Express LLC \| Invoice NEX-[A-Za-z0-9._-]{1,60} \| Load [A-Za-z0-9._-]{1,60}$/.test(subject));
}
const address=x=>String(x?.emailAddress?.address||'').toLowerCase();
const safeId=x=>typeof x==='string'&&x.length>0&&x.length<=2048&&!/[\s\x00-\x1f\x7f]/.test(x);
const internetId=x=>typeof x==='string'&&/^<[^<>\s\x00-\x1f\x7f]{3,990}>$/.test(x);
// Outlook Sent Items can put the invoice first and the total last. Treat the
// invoice suffix only as a hint; SQL checks the actual load, total and PDF.
const outlookInvoice=/^Automatic reply: Invoice (NEX-[A-Za-z0-9._-]{1,60}) \| ([A-Za-z0-9][A-Za-z0-9&'(),. /_-]{0,119}) \| Narta Express LLC \| \$(?:[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3}|0|[1-9][0-9]{0,11})\.[0-9]{2}$/;
export function firstlineSubject(subject){
 if(typeof subject!=='string'||subject.length>300||/[\x00-\x1f\x7f]/.test(subject)||/[\s\p{P}]\d+\s+of\s+\d+\s*$/iu.test(subject))return null;
 const sent=subject.match(outlookInvoice);
 if(sent){
  if(/NEX-|\d+ +of +\d+|supplemental/i.test(sent[2]))return null;
  return {invoiceNumber:sent[1],loadHint:sent[1].slice(4)};
 }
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
// Only these label/target pairs appeared in the verified standard footer.
// SafeLinks tracking parameters may vary; their decoded destination cannot.
const footerTargets=new Map([
 ['mobile app','https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app'],
 ['www.firstlinefundinggroup.com','http://www.firstlinefundinggroup.com/']
]);
function knownFooterTarget(raw,target){
 if(raw===target)return true;
 try{
  const u=new URL(raw),keys=[...u.searchParams.keys()];
  return u.origin==='https://na01.safelinks.protection.outlook.com'&&u.pathname==='/'&&!u.username&&!u.password&&!u.hash&&
   keys.length===4&&['url','data','sdata','reserved'].every(k=>u.searchParams.getAll(k).length===1)&&
   u.searchParams.get('url')===target&&u.searchParams.get('reserved')==='0'&&
   /^[A-Za-z0-9|+/=.%-]{1,2048}$/.test(u.searchParams.get('data'))&&
   /^[A-Za-z0-9+/]{43}=$/.test(u.searchParams.get('sdata'));
 }catch{return false;}
}
// A single replacement pass handles known plain-text link renderings only.
// It cannot recursively erase nested markup or discard unknown URL targets.
const footerLink=/\[(_?)(Mobile App|www\.firstlinefundinggroup\.com)\1\]\((https?:\/\/[^\s<>\[\]()]+)\)|\b(Mobile App|www\.firstlinefundinggroup\.com)\s*(?:<(https?:\/\/[^\s<>]+)>|\[(https?:\/\/[^\s\[\]]+)\])/gi;
const normalizeReceipt=text=>text.replace(/\u2013/g,'-').replace(/\s+/g,' ').trim()
 .replace(footerLink,(whole,_emphasis,markdownLabel,markdownUrl,plainLabel,angleUrl,bracketUrl)=>{
  const label=markdownLabel||plainLabel,target=footerTargets.get(label.toLowerCase());
  return knownFooterTarget(markdownUrl||angleUrl||bracketUrl,target)?label:whole;
 }).toLowerCase();
// Whole-body equality still rejects unknown, quoted or contradictory content;
// no general markup, signature, link or clause stripping is allowed.
const acknowledgment='Your invoices have been received. Thank you!';
const fullFooter='Please consider using our FirstLine Mobile App or desktop login at www.firstlinefundinggroup.com for fast and easy invoice submission and credit checks. '+
 'For questions, please contact your personal Account Manager. '+
 'Our office hours are Monday - Friday 8:00 a.m. - 4:30 p.m. Central time. '+
 'FirstLine Funding Group A division of First Bank & Trust '+
 '1108 S Washington Avenue | PO Box 328 | Madison, SD 57042 '+
 '877.609.6717 (toll-free) | 605.427.4591 (local) www.firstlinefundinggroup.com';
const receiptBodies=new Set([acknowledgment,acknowledgment+' Please consider using our FirstLine Mobile App.',
 acknowledgment+' '+fullFooter].map(normalizeReceipt));
// Allow only the office-hours bulletin between the receipt and the complete footer.
// Unknown wording, payment instructions and exceptions still require review.
const officeMonth='(?:January|February|March|April|May|June|July|August|September|October|November|December)';
const officeDay='(?:[1-9]|[12][0-9]|3[01])(?:st|nd|rd|th)';
const officeDate='(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), '+officeMonth+' '+officeDay;
const officeTime='(?:[1-9]|1[012]):[0-5][0-9] [ap]\\.m\\.';
const holidayHours=new RegExp('^'+officeMonth+' '+officeDay+' and '+officeDay+' ?:'+
 ' FirstLine Funding Group will be closing at '+officeTime+' '+officeDate+'\\.'+
 ' Invoice submission CUT OFF TIME is '+officeTime+' Central Time\\.'+
 ' FFG will be closed '+officeDate+' for the holiday\\. We will reopen '+officeDate+' at '+officeTime+' Central Time\\.'+
 ' We appreciate your business and cooperation in giving our staff time to spend with family and friends and apologize for any inconvenience\\.'+
 ' Please contact your Account Manager with any questions\\.$','i');
function verifiedReceiptBody(body){
 // Some plain-text renderers preserve the holiday bulletin's emphasis and
 // wrap the two hyphens in the known mobile link. Keep the full text checks.
 const rendered=/\[_Mobile\s+App_\]\(/.test(body)&&body.includes('[_www.firstlinefundinggroup.com_](');
 const text=normalizeReceipt(rendered?body
  .replace(/_([a-z]+ [0-9]{1,2}[a-z]{2} and [0-9]{1,2}[a-z]{2})_(?= ?:)/i,'$1')
  .replace(/_([a-z]+, [^_]{1,140}Central Time\.)_/i,'$1')
  .replace('**FirstLine Funding Group**','FirstLine Funding Group')
  .replace(/firstlinefunding-\r?\ngroup%2Fabout-us%2Fmobile-\r?\napp&data=/g,'firstlinefunding-group%2Fabout-us%2Fmobile-app&data='):body);
 if(receiptBodies.has(text))return true;
 if(!text.startsWith(acknowledgment.toLowerCase()+' ')||!text.endsWith(' '+fullFooter.toLowerCase()))return false;
 return holidayHours.test(text.slice(acknowledgment.length+1,-fullFooter.length-1));
}
const safeLink=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(u.hostname)?u.href:null;}catch{return null;}};
export function firstlineEvidence(m,expected){
 const metadata=firstlineMetadata(m);
 if(!metadata||metadata.messageId!==expected?.messageId||metadata.invoiceNumber!==expected.invoiceNumber||
   metadata.subject!==expected.subject||Date.parse(metadata.receivedAt)!==Date.parse(expected.receivedAt)||
   !internetId(m.internetMessageId)||m.uniqueBody?.contentType?.toLowerCase()!=='text'||
   typeof m.uniqueBody.content!=='string'||m.uniqueBody.content.length>24000||
   !verifiedReceiptBody(m.uniqueBody.content))return null;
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
// A provider's acceptance ID is not the Internet Message-ID. Look up only the
// signed reply's exact parent in the office CC copies or Outlook Sent Items.
// SQL binds these hashes and the sent time to the current accepted packet.
export async function firstlineSubmission(e,recipient,{token,request}){
 if(!e?.authPass||!e.loadHint||e.invoiceNumber!=='NEX-'+e.loadHint||
   !internetId(e.parentId)||!/^<[^@<>]+@[^@<>]+>$/.test(e.parentId))return null;
 const domain=/@email\.amazonses\.com>$/i.test(e.parentId);
 if(e.subject!=='Automatic reply: Narta Express LLC | Invoice '+e.invoiceNumber+' | Load '+e.loadHint&&
    (domain||!outlookInvoice.test(e.subject)||firstlineSubject(e.subject)?.invoiceNumber!==e.invoiceNumber))return null;
 if(!domain&&address(recipient)!==office)return null;
 const root='https://graph.microsoft.com/v1.0/me/'+(domain?'messages':'mailFolders/sentitems/messages');
 const headers={Authorization:'Bearer '+token,Prefer:'IdType="ImmutableId"'};
 const read=async(url,limit)=>{
  const r=await request(url,{method:'GET',headers,redirect:'error'});
  if(!r.ok)throw Error('firstline_parent_unavailable');
  return boundedBytes(r.body,limit);
 };
 const get=async url=>JSON.parse(new TextDecoder().decode(await read(url,128*1024)));
 const q=new URLSearchParams({'$filter':"internetMessageId eq '"+e.parentId.replaceAll("'","''")+"'",
  '$select':'id,internetMessageId,subject,from,sender,toRecipients,ccRecipients,bccRecipients,sentDateTime,isDraft,hasAttachments,changeKey','$top':'2'});
 const page=await get(root+'?'+q);
 if(!Array.isArray(page.value)||page.value.length!==1||page['@odata.nextLink'])return null;
 const sent=page.value[0],from=domain?docs:office;
 const validPathId=id=>safeId(id)&&id!=='.'&&id!=='..';
 if(!validPathId(sent.id)||!safeId(sent.changeKey)||sent.isDraft!==false||sent.hasAttachments!==true||
   sent.internetMessageId!==e.parentId||'Automatic reply: '+sent.subject!==e.subject||
   address(sent.from)!==from||address(sent.sender)!==from||
   !Array.isArray(sent.toRecipients)||sent.toRecipients.length!==1||address(sent.toRecipients[0])!==FIRSTLINE_RECEIPT_SENDER||
   !Array.isArray(sent.ccRecipients)||sent.ccRecipients.length!==(domain?1:0)||(domain&&address(sent.ccRecipients[0])!==office)||
   !Array.isArray(sent.bccRecipients)||sent.bccRecipients.length!==0||
   typeof sent.sentDateTime!=='string'||!Number.isFinite(Date.parse(sent.sentDateTime))||
   Date.parse(sent.sentDateTime)>Date.parse(e.receivedAt))return null;
 const path=root+'/'+encodeURIComponent(sent.id);
 const files=await get(path+'/attachments?$select=id,name,contentType,isInline&$top=3');
 if(!Array.isArray(files.value)||files['@odata.nextLink']||files.value.length<1||files.value.length>(domain?2:1))return null;
 const byName=new Map(),ids=new Set();
 for(const file of files.value){
  if(!validPathId(file.id)||ids.has(file.id)||byName.has(file.name)||
    file['@odata.type']!=='#microsoft.graph.fileAttachment'||file.isInline!==false||
    !['application/pdf','application/octet-stream'].includes(file.contentType?.toLowerCase()))return null;
  ids.add(file.id);
  byName.set(file.name,file.id);
 }
 const packet=byName.get(e.invoiceNumber+'.pdf'),rate=byName.get(e.invoiceNumber+'-Updated-RateCon.pdf');
 if(!packet||(byName.size===2&&!rate))return null;
 // Domain submissions have a 4 MiB combined base64 limit. Hash raw bytes
 // without storing the PDFs, their Graph URLs or the mailbox credentials.
 let remaining=3*1024*1024;
 const digest=async id=>{
  const bytes=await read(path+'/attachments/'+encodeURIComponent(id)+'/$value',remaining);
  if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw Error('firstline_parent_file');
  remaining-=bytes.length;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('');
 };
 const packetSha256=await digest(packet),rateSha256=rate?await digest(rate):null;
 const current=await get(path+'?$select=id,isDraft,changeKey');
 if(current.id!==sent.id||current.isDraft!==false||current.changeKey!==sent.changeKey)return null;
 return {parentId:e.parentId,transport:domain?'domain':'outlook',sentAt:sent.sentDateTime,packetSha256,rateSha256};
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
