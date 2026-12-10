import {PDFDocument} from 'pdf-lib';
import {officeDraftAccessToken,portal,project,rpc} from '../_shared/operator-outlook.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const office='nartaexpress@hotmail.com';
const recipient='ffg@firstlinefundinggroup.com';
const graph='https://graph.microsoft.com/v1.0/me/messages';
export const invoiceDraftLimits=Object.freeze({maxBytes:18*1024*1024,maxAttachments:20});
const maxBody=26*1024*1024,smallFile=3000000,uploadChunk=10*320*1024;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash=/^[0-9a-f]{64}$/;
const types=new Set(['application/pdf','image/jpeg','image/png','image/webp']);
const headers={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store',Vary:'Origin'};
const result=(status,code=200,extra={})=>Response.json({status,...extra},{status:code,headers});
const limitResult=()=>result('too_large',413,invoiceDraftLimits);
const connectResult=()=>result('needs_connection',409,{connectUrl:project+'/functions/v1/rr-outlook-sender/connect?drafts=1'});
const matches=(v,re)=>typeof v==='string'&&re.test(v);
const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys;
const revision=n=>Number.isSafeInteger(n)&&n>=0;
const cents=n=>Number.isSafeInteger(n)&&n>0&&n<1e12;
const title=v=>'Narta Express LLC | Invoice '+v.number+' | Load '+v.number.slice(4);
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const id=value=>{
  if(typeof value!=='string'||!value.length||value.length>2048||/[\x00-\x20\x7f]/.test(value))throw Error('provider');
  return encodeURIComponent(value);
};

function validManifest(v){
  if(!shape(v,'approved,attachments,date,freightCents,grossCents,loadId,number,receipts,revision,sources,totalCents')||
    v.approved!==true||!matches(v.loadId,uuid)||!revision(v.revision)||
    !matches(v.number,/^NEX-[A-Za-z0-9._-]{1,60}$/)||!matches(v.date,/^20\d\d-\d\d-\d\d$/)||
    !cents(v.grossCents)||!cents(v.freightCents)||!cents(v.totalCents)||
    !Array.isArray(v.sources)||v.sources.length<2||v.sources.length>100||
    !Array.isArray(v.receipts)||v.receipts.length>100||!Array.isArray(v.attachments)||!v.attachments.length)return false;
  const ids=new Set(),hashes=new Set(),local=new Set();
  for(const s of v.sources){
    if(!shape(s,'id,revision,sha256')||!matches(s.sha256,hash)||!revision(s.revision)||
      ids.has(s.id)||hashes.has(s.sha256))return false;
    if(!matches(s.id,uuid)){
      if(typeof s.id!=='string'||!s.id.startsWith('local-')||!uuid.test(s.id.slice(6))||s.revision!==0)return false;
      local.add(s.id);
    }
    ids.add(s.id);hashes.add(s.sha256);
  }
  if(ids.size-local.size<2)return false;
  const receiptIds=new Set(),refs=new Set();
  let total=v.freightCents;
  for(const r of v.receipts){
    if(!(shape(r,'cents,docId,payer,reference,treatment')||shape(r,'cents,docId,payer,treatment'))||
      !ids.has(r.docId)||r.docId===v.sources[0].id||receiptIds.has(r.docId)||!cents(r.cents))return false;
    receiptIds.add(r.docId);local.delete(r.docId);
    if(r.reference!=null&&r.reference!==''){
      if(!matches(r.reference,/^[\x20-\x7e]{1,64}$/))return false;
      const ref=r.reference.toUpperCase().replace(/[^A-Z0-9]/g,'');
      if(!ref||refs.has(ref))return false;
      refs.add(ref);
    }
    if(r.payer==='broker'&&r.treatment==='records')continue;
    if(r.payer!=='carrier'||!['included','reimburse'].includes(r.treatment))return false;
    if(r.treatment==='reimburse')total+=r.cents;
  }
  return !local.size&&total===v.totalCents;
}

async function readAttachments(v){
  if(v.attachments.length>invoiceDraftLimits.maxAttachments)throw Error('too_large');
  const ids=new Set(),names=new Set(),files=[];
  let total=0;
  for(const a of v.attachments){
    if(!shape(a,'base64,id,kind,name,sha256,type')||ids.has(a.id)||!matches(a.sha256,hash)||
      !types.has(a.type)||!['invoice','ratecon','pod','supporting','expense'].includes(a.kind)||
      typeof a.name!=='string'||!a.name.trim()||a.name.length>180||/[\x00-\x1f\x7f/\\]/.test(a.name)||
      names.has(a.name.toLowerCase())||typeof a.base64!=='string'||!a.base64)throw Error('invalid');
    ids.add(a.id);names.add(a.name.toLowerCase());
    if(a.id==='invoice'){
      if(a.kind!=='invoice'||a.type!=='application/pdf')throw Error('invalid');
    }else if(a.kind==='invoice'||!v.sources.some(s=>s.id===a.id))throw Error('invalid');
    if(a.base64.length>4*Math.ceil(invoiceDraftLimits.maxBytes/3))throw Error('too_large');
    const binary=atob(a.base64);
    total+=binary.length;
    if(total>invoiceDraftLimits.maxBytes)throw Error('too_large');
    if(!binary.length||btoa(binary)!==a.base64)throw Error('invalid');
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    if(await digest(bytes)!==a.sha256)throw Error('invalid');
    if(a.type==='application/pdf'&&!binary.startsWith('%PDF-')||
      a.type==='image/jpeg'&&!(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)||
      a.type==='image/png'&&!binary.startsWith('\x89PNG\r\n\x1a\n')||
      a.type==='image/webp'&&!(binary.startsWith('RIFF')&&binary.slice(8,12)==='WEBP'))throw Error('invalid');
    if(a.id==='invoice'){
      const pdf=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
      if(pdf.isEncrypted||!pdf.getPageCount()||pdf.getTitle()!==title(v)||pdf.getAuthor()!=='Narta Express LLC'||
        pdf.getSubject()!=='Invoice '+v.number+' | '+v.date+' | USD cents '+v.totalCents)throw Error('invalid');
    }
    files.push({...a,bytes});
  }
  if(!ids.has('invoice'))throw Error('invalid');
  return files;
}

function message(v,files){
  const kinds=new Set(files.map(a=>a.kind));
  const included=['invoice '+v.number,...(kinds.has('ratecon')?['the rate confirmation']:[]),
    ...(kinds.has('pod')?['signed delivery documents']:[]),
    ...([...kinds].some(k=>['supporting','expense'].includes(k))?['receipts']:[])];
  const notes=[];
  if(v.receipts.some(r=>r.payer==='broker'))notes.push('Broker-paid lumper charges have not been added to the amount due.');
  if(v.receipts.some(r=>r.treatment==='included'))notes.push('Lumper charges already covered by the freight rate have not been added again.');
  return {subject:title(v),toRecipients:[{emailAddress:{address:recipient}}],
    body:{contentType:'Text',content:['Hello,','',
      'Please find '+included.join(', ')+' attached for load '+v.number.slice(4)+'.',
      ...notes,'','Thank you,','Narta Express LLC'].join('\n')}};
}

function graphHeaders(token,json=false){
  return {Authorization:'Bearer '+token,Prefer:'IdType="ImmutableId"',...(json?{'Content-Type':'application/json'}:{})};
}
function safeOutlookUrl(raw){
  const url=new URL(raw);
  if(url.protocol!=='https:'||url.username||url.password||url.port||
    !['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(url.hostname))throw Error('provider');
  return url.href;
}
async function checkedJson(response){
  if(!response.ok)throw Error('provider');
  return response.json();
}

async function attachFile(messageId,file,token,deps){
  const path=graph+'/'+id(messageId)+'/attachments';
  if(file.bytes.length<smallFile){
    const response=await deps.request(path,{method:'POST',headers:graphHeaders(token,true),
      body:JSON.stringify({'@odata.type':'#microsoft.graph.fileAttachment',name:file.name,contentType:file.type,
        contentBytes:file.base64,isInline:false})});
    if(response.status!==201)throw Error('provider');
    return;
  }
  const session=await checkedJson(await deps.request(path+'/createUploadSession',{
    method:'POST',headers:graphHeaders(token,true),
    body:JSON.stringify({AttachmentItem:{attachmentType:'file',name:file.name,size:file.bytes.length,
      contentType:file.type,isInline:false}})}));
  const uploadUrl=safeOutlookUrl(session.uploadUrl);
  if(!Array.isArray(session.nextExpectedRanges)||session.nextExpectedRanges[0]!=='0-')throw Error('provider');
  // The opaque URL already carries its upload credential. Never append the
  // bearer token or follow a redirect to another service.
  for(let start=0;start<file.bytes.length;start+=uploadChunk){
    const end=Math.min(start+uploadChunk,file.bytes.length);
    const response=await deps.request(uploadUrl,{method:'PUT',redirect:'error',
      headers:{'Content-Type':'application/octet-stream','Content-Length':String(end-start),
        'Content-Range':`bytes ${start}-${end-1}/${file.bytes.length}`},body:file.bytes.subarray(start,end)});
    if(end===file.bytes.length){if(response.status!==201)throw Error('provider');}
    else{
      const next=await checkedJson(response);
      if(response.status!==200||next.nextExpectedRanges?.length!==1||next.nextExpectedRanges[0]!==end+'-')
        throw Error('provider');
    }
  }
}

// Reopen the provider's stored draft and compare every actual attachment byte.
// A local share promise, filename or successful POST alone is insufficient.
async function verifyDraft(messageId,v,files,token,deps,{allowSent=false}={}){
  const path=graph+'/'+id(messageId);
  const msg=await checkedJson(await deps.request(path+'?$select=id,isDraft,changeKey,subject,toRecipients,ccRecipients,bccRecipients,webLink,from,sender',
    {headers:graphHeaders(token)}));
  if(msg.id!==messageId||!(msg.isDraft===true||(allowSent&&msg.isDraft===false))||typeof msg.changeKey!=='string'||!msg.changeKey||msg.subject!==title(v)||msg.toRecipients?.length!==1||
    msg.toRecipients[0]?.emailAddress?.address?.toLowerCase()!==recipient||
    (msg.ccRecipients?.length||0)!==0||(msg.bccRecipients?.length||0)!==0)throw Error('provider');
  for(const who of [msg.from,msg.sender]){
    if(who?.emailAddress?.address&&who.emailAddress.address.toLowerCase()!==office)throw Error('provider');
  }
  const webLink=safeOutlookUrl(msg.webLink);
  const list=await checkedJson(await deps.request(path+'/attachments?$select=id,name,contentType,size,isInline&$top=25',
    {headers:graphHeaders(token)}));
  if(!Array.isArray(list.value)||list['@odata.nextLink']||list.value.length!==files.length)throw Error('provider');
  const seen=new Set();
  for(const a of list.value){
    const file=files.find(f=>f.name===a.name);
    if(!file||seen.has(file.id)||a['@odata.type']!=='#microsoft.graph.fileAttachment'||a.isInline!==false||
      a.contentType!==file.type)throw Error('provider');
    seen.add(file.id);
    const response=await deps.request(path+'/attachments/'+id(a.id)+'/$value',{headers:graphHeaders(token)});
    if(!response.ok)throw Error('provider');
    const bytes=await boundedBytes(response.body,file.bytes.length);
    if(bytes.length!==file.bytes.length||await digest(bytes)!==file.sha256)throw Error('provider');
  }
  const final=await checkedJson(await deps.request(path+'?$select=id,isDraft,changeKey',{headers:graphHeaders(token)}));
  if(final.id!==messageId||final.isDraft!==msg.isDraft||final.changeKey!==msg.changeKey)throw Error('provider');
  return {webLink,attachmentCount:files.length,...(allowSent?{sent:msg.isDraft===false}:{})};
}

// Internal trusted workers may call this after establishing owner authority and
// a matched failure. The public handler authenticates the owner before routing.
export async function prepareOriginalInvoiceResend(v,deps){
  if(!(shape(v,'approved,documentId,loadId,mode,revision,sha256')||
      shape(v,'approved,documentId,loadId,mode,previousClaimId,revision,sha256'))||v.mode!=='resend'||v.approved!==true||
    !matches(v.loadId,uuid)||!matches(v.documentId,uuid)||!matches(v.sha256,hash)||!revision(v.revision)||
    (v.previousClaimId!=null&&!matches(v.previousClaimId,uuid)))return result('invalid',400);
  const call=(name,body)=>rpc(name,body,deps);
  const context={p_actor:owner,p_load_id:v.loadId,p_document_id:v.documentId,
    p_revision:v.revision,p_sha256:v.sha256};
  let original,files,packet;
  try{
    original=await call('rr_company_invoice_resend_context',context);
    if(original?.status!=='valid')return result(['denied','stale'].includes(original?.status)?original.status:'review');
    if(!matches(original.number,/^NEX-[A-Za-z0-9._-]{1,60}$/)||!cents(original.amountCents)||
      typeof original.pdf!=='string'||original.pdf.length>4*Math.ceil(invoiceDraftLimits.maxBytes/3))throw Error();
    const bytes=Uint8Array.from(atob(original.pdf),c=>c.charCodeAt(0));
    if(!bytes.length||bytes.length>invoiceDraftLimits.maxBytes||await digest(bytes)!==v.sha256)throw Error();
    const pdf=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
    const subject=pdf.getSubject(),prefix='Invoice '+original.number+' | ',suffix=' | USD cents '+original.amountCents;
    if(pdf.isEncrypted||!pdf.getPageCount()||pdf.getTitle()!==title(original)||pdf.getAuthor()!=='Narta Express LLC'||
      typeof subject!=='string'||!subject.startsWith(prefix)||!subject.endsWith(suffix)||
      !/^20\d\d-\d\d-\d\d$/.test(subject.slice(prefix.length,-suffix.length)))throw Error();
    packet={number:original.number};
    files=[{id:'invoice',kind:'invoice',name:original.number+'.pdf',type:'application/pdf',
      sha256:v.sha256,base64:original.pdf.replace(/\s/g,''),bytes}];
  }catch{return result('review');}
  let token;
  try{token=await officeDraftAccessToken(call,deps);}
  catch(error){return error.message==='draft_connection'?connectResult():result('unavailable',503);}
  let job;
  try{job=await call('rr_company_invoice_resend_claim',{...context,p_previous_claim_id:v.previousClaimId||null});}
  catch{return result('unavailable',503);}
  if(job?.status==='previous_sent'&&matches(job.claim_id,uuid))return result('previous_sent',200,{previousClaimId:job.claim_id});
  if(!['claimed','ready','checking'].includes(job?.status))return result(
    ['preparing','review','stale','denied'].includes(job?.status)?job.status:'review');
  if(!matches(job.claim_id,uuid))return result('review');
  const claim={p_actor:owner,p_load_id:v.loadId,p_claim_id:job.claim_id};
  const finish=(status,verified={})=>call('rr_company_invoice_resend_finish',{...claim,p_status:status,
    p_web_link:verified.webLink||null,p_attachment_count:verified.attachmentCount??null});
  try{
    let messageId=job.graph_id;
    if(job.status==='claimed'){
      const amount=(original.amountCents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
      const copy={subject:title(packet),toRecipients:[{emailAddress:{address:recipient}}],body:{contentType:'Text',content:[
        'Hello,','','Attached is another copy of the original invoice '+original.number+' for load '+original.number.slice(4)+'.',
        'The invoice number and amount of $'+amount+' are unchanged. Please process this invoice only once.',
        'Please confirm receipt of this PDF.','','Thank you,','Narta Express LLC'].join('\n')}};
      const response=await deps.request(graph,{method:'POST',headers:graphHeaders(token,true),body:JSON.stringify(copy)});
      if(response.status!==201)throw Error('provider');
      const created=await response.json();id(created.id);
      if(created.isDraft!==true)throw Error('provider');
      messageId=created.id;
      if(await call('rr_company_invoice_resend_record',{...claim,p_graph_id:messageId})!==true)throw Error('provider');
      await attachFile(messageId,files[0],token,deps);
    }
    const verified=await verifyDraft(messageId,packet,files,token,deps,{allowSent:job.status!=='claimed'});
    if(verified.sent){
      if(await finish('sent',verified)!=='sent')return result('review');
      return result('previous_sent',200,{previousClaimId:job.claim_id});
    }
    const saved=await finish('ready',verified);
    if(saved!=='ready')return result(['stale','denied'].includes(saved)?saved:'review');
    return result('ready',200,{webLink:verified.webLink,attachmentCount:1});
  }catch{
    try{await finish('review');}catch{/* Preserve the original reservation after an ambiguous response. */}
    return result('review');
  }
}

export async function handleInvoiceDraft(req,deps){
  if(req.headers.has('origin')&&req.headers.get('origin')!==portal)return result('denied',403);
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return result('invalid',405);
  const auth=req.headers.get('authorization')||'';
  if(!/^Bearer [^\s,]{1,8192}$/i.test(auth))return result('denied',401);
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''))return result('invalid',415);
  const anon=deps.getEnv('SUPABASE_ANON_KEY');
  if(!anon||!deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')||deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)
    return result('unavailable',503);
  try{
    const identity=await deps.request(project+'/auth/v1/user',{headers:{apikey:anon,Authorization:auth}});
    if(!identity.ok||(await identity.json())?.id!==owner)return result('denied',403);
  }catch{return result('unavailable',503);}
  let v,files;
  try{
    v=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,maxBody)));
    if(v?.mode==='resend')return prepareOriginalInvoiceResend(v,deps);
    if(!validManifest(v))return result('invalid',400);
    files=await readAttachments(v);
  }catch(error){return ['too_large','Content too large'].includes(error.message)?limitResult():result('invalid',400);}
  const call=(name,body)=>rpc(name,body,deps);
  let token;
  try{token=await officeDraftAccessToken(call,deps);}
  catch(error){return error.message==='draft_connection'?connectResult():result('unavailable',503);}
  const packet={revision:v.revision,grossCents:v.grossCents,number:v.number,date:v.date,
    totalCents:v.totalCents,freightCents:v.freightCents,receipts:v.receipts,sources:v.sources};
  const attachments=files.map(a=>({id:a.id,kind:a.kind,name:a.name,type:a.type,sha256:a.sha256,bytes:a.bytes.length}));
  const manifest=await digest(new TextEncoder().encode(JSON.stringify({packet,attachments})));
  let job;
  try{job=await call('rr_company_invoice_draft_claim',{p_actor:owner,p_load_id:v.loadId,
    p_manifest_sha256:manifest,p_packet:packet,p_attachments:attachments});}
  catch{return result('unavailable',503);}
  if(!['claimed','ready','checking'].includes(job?.status))return result(
    ['preparing','review','stale','invoiced','invalid','denied'].includes(job?.status)?job.status:'review');
  if(!matches(job.claim_id,uuid))return result('review');
  const claim={p_actor:owner,p_load_id:v.loadId,p_claim_id:job.claim_id,p_manifest_sha256:manifest};
  async function finish(status,verified={}){
    return call('rr_company_invoice_draft_finish',{...claim,p_status:status,
      p_web_link:verified.webLink||null,p_attachment_count:verified.attachmentCount??null});
  }
  try{
    let messageId=job.graph_id;
    if(job.status==='claimed'){
      // Create only a draft. There is no /send or /sendMail operation here.
      const created=await deps.request(graph,{method:'POST',headers:graphHeaders(token,true),body:JSON.stringify(message(v,files))});
      if(created.status!==201)throw Error('provider');
      const draft=await created.json();
      id(draft.id);
      if(draft.isDraft!==true)throw Error('provider');
      messageId=draft.id;
      if(await call('rr_company_invoice_draft_record',{...claim,p_graph_id:messageId})!==true)throw Error('provider');
      for(const file of files)await attachFile(messageId,file,token,deps);
    }
    const verified=await verifyDraft(messageId,v,files,token,deps);
    const saved=await finish('ready',verified);
    if(saved!=='ready')return result(['stale','invoiced','denied'].includes(saved)?saved:'review');
    return result('ready',200,verified);
  }catch{
    // An ambiguous provider response keeps the original reservation. A retry
    // cannot manufacture another email or pretend a partial draft is ready.
    try{await finish('review');}catch{/* Keep the persistent preparation lock. */}
    return result('review');
  }
}
