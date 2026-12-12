import {officeDraftAccessToken,project,rpc} from '../_shared/operator-outlook.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {retryAfterSeconds} from '../_shared/mail-request.js';
import {prepareOriginalInvoiceResend} from '../rr-company-invoice-draft/worker.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const office='nartaexpress@hotmail.com',recipient='ffg@firstlinefundinggroup.com';
const graph='https://graph.microsoft.com/v1.0/me';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash=/^[0-9a-f]{64}$/;
const messageId=/^<[^<>\s\x00-\x1f\x7f]{3,990}>$/;
const address=who=>who?.emailAddress?.address?.toLowerCase();
const title=number=>'Narta Express LLC | Invoice '+number+' | Load '+number.slice(4);
const instant=value=>typeof value==='string'?Date.parse(value):NaN;
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const escapeOdata=value=>value.replaceAll("'","''");
function safeId(value){
  if(typeof value!=='string'||!value.length||value.length>2048||/[\x00-\x20\x7f]/.test(value))throw Error('invalid_provider_id');
  return encodeURIComponent(value);
}
function readableBody(body){
  if(typeof body?.content!=='string'||body.content.length>256*1024)return '';
  if(body.contentType?.toLowerCase()!=='html')return body.content.replaceAll('\r\n','\n');
  return body.content.replace(/<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi,'')
    .replace(/<(?:br\b[^>]*|\/p|\/div|\/tr|\/pre)\s*>/gi,'\n')
    .replace(/<[^>]*>/g,tag=>messageId.test(tag)&&tag.includes('@')?tag:'')
    .replace(/&(?:lt|gt|amp|quot|apos|nbsp);|&#(?:x[0-9a-f]+|\d+);/gi,entity=>{
      const named={'&lt;':'<','&gt;':'>','&amp;':'&','&quot;':'"','&apos;':"'",'&nbsp;':' '};
      if(named[entity.toLowerCase()])return named[entity.toLowerCase()];
      const n=entity[2].toLowerCase()==='x'?parseInt(entity.slice(3,-1),16):parseInt(entity.slice(2,-1),10);
      return Number.isSafeInteger(n)&&n>0&&n<=0x10ffff?String.fromCodePoint(n):'';
    }).replaceAll('\r\n','\n');
}
function unfoldOriginalHeaders(block){
  const lines=block.split('\n');
  const indents=lines.filter(line=>/^[ \t]*[A-Za-z0-9!#$%&'*+.^_`|~-]+:/.test(line))
    .map(line=>line.match(/^[ \t]*/)[0]);
  let common=indents[0]||'';
  for(const indent of indents)while(common&&!indent.startsWith(common))common=common.slice(0,-1);
  // Renderers indent the entire quoted header block. Remove only its shared
  // prefix so real RFC continuation whitespace remains available for folding.
  return lines.map(line=>common&&line.startsWith(common)?line.slice(common.length):line).join('\n')
    .replace(/\n[ \t]+/g,' ');
}

// Graph may omit the From field on its own postmaster messages. Require an
// exact postmaster Sender, and reject any conflicting explicit From address.
// Exchange's personal-mailbox NDR includes a machine-generated diagnostic and
// original headers in its text/HTML body. Subject alone never establishes a failure.
export function parseInvoiceNdr(message,number){
  if((message.from!=null&&address(message.from)!=='postmaster@outlook.com')||
    address(message.sender)!=='postmaster@outlook.com'||
    message.subject!=='Undeliverable: '+title(number)||!messageId.test(message.internetMessageId||''))return null;
  const text=readableBody(message.body).replace(/\*\*(Delivery has failed to these recipients or groups:|Diagnostic information for administrators:|Original message headers:)\*\*/gi,'$1');
  const marker=text.match(/^[ \t]*Original message headers:[ \t]*\n/im);
  if(!marker||!/^\s*Delivery has failed to these recipients or groups:/im.test(text))return null;
  const diagnostic=text.slice(0,marker.index);
  if(!/Diagnostic information for administrators:/i.test(diagnostic)||
    !/Generating server:\s*[A-Za-z0-9.-]+\.prod\.outlook\.com\b/i.test(diagnostic)||
    !/Remote server returned[^\n]*(?:\n[^\n]*){0,3}\b5\.\d{1,3}\.\d{1,3}\b/i.test(diagnostic)||
    !new RegExp('(?:^|[\\s<;(])'+recipient.replaceAll('.','\\.')+'(?:$|[\\s>;)])','im').test(diagnostic))return null;
  const headers=unfoldOriginalHeaders(text.slice(marker.index+marker[0].length));
  const ids=[...headers.matchAll(/^Message-ID:[ \t]*(<[^\n]+>)[ \t]*$/gim)].map(m=>m[1].trim());
  if(ids.length!==1||!messageId.test(ids[0])||ids[0]===message.internetMessageId)return null;
  const subjects=[...headers.matchAll(/^Subject:[ \t]*(.+)$/gim)].map(m=>m[1].trim());
  if(subjects.length!==1||subjects[0]!==title(number))return null;
  if(!Number.isFinite(instant(message.receivedDateTime)))return null;
  return {originalMessageId:ids[0],ndrMessageId:message.internetMessageId,receivedAt:message.receivedDateTime};
}

function validJob(job){
  return job?.owner_id===owner&&['claim_id','lease_id','load_id','document_id'].every(k=>uuid.test(job[k]||''))&&
    hash.test(job.sha256||'')&&/^NEX-[A-Za-z0-9._-]{1,60}$/.test(job.invoice_number||'')&&
    Number.isSafeInteger(job.revision)&&job.revision>0&&Number.isSafeInteger(job.byte_size)&&
    job.byte_size>=12&&job.byte_size<=18874368&&Number.isFinite(instant(job.accepted_at))&&
    (job.cutoff_at===null||Number.isFinite(instant(job.cutoff_at)));
}
async function graphJson(url,token,deps){
  const response=await deps.request(url,{headers:{Authorization:'Bearer '+token,
    Prefer:'IdType="ImmutableId", outlook.body-content-type="text"'}});
  if(response.status===429){
    const error=Error('throttle');error.retryAfter=retryAfterSeconds(response);throw error;
  }
  if(!response.ok)throw Error('provider');
  return JSON.parse(new TextDecoder().decode(await boundedBytes(response.body,1024*1024)));
}
function collectionUrl(folder,filter,select,top){
  const url=new URL(graph+'/mailFolders/'+folder+'/messages');
  url.searchParams.set('$filter',filter);url.searchParams.set('$select',select);url.searchParams.set('$top',String(top));
  return url.href;
}

export async function verifyInvoiceBounce(job,ndr,token,deps){
  const evidence=parseInvoiceNdr(ndr,job.invoice_number);
  if(!evidence||instant(evidence.receivedAt)<instant(job.accepted_at)-120000||
    instant(evidence.receivedAt)>Date.now()+300000||
    (job.cutoff_at&&instant(evidence.receivedAt)<=instant(job.cutoff_at)))return null;
  const select='id,internetMessageId,isDraft,subject,from,sender,toRecipients,ccRecipients,bccRecipients,sentDateTime,changeKey';
  const matches=await graphJson(collectionUrl('sentitems',"internetMessageId eq '"+escapeOdata(evidence.originalMessageId)+"'",select,2),token,deps);
  if(!Array.isArray(matches.value)||matches.value.length!==1||matches['@odata.nextLink'])return null;
  // The authenticated Sent Items record may also omit From; Sender is still
  // required to match the office account and any explicit From must agree.
  const sent=matches.value[0],sentAt=instant(sent.sentDateTime);
  if(sent.isDraft!==false||sent.internetMessageId!==evidence.originalMessageId||sent.subject!==title(job.invoice_number)||
    (sent.from!=null&&address(sent.from)!==office)||address(sent.sender)!==office||sent.toRecipients?.length!==1||
    address(sent.toRecipients[0])!==recipient||(sent.ccRecipients?.length||0)!==0||(sent.bccRecipients?.length||0)!==0||
    !Number.isFinite(sentAt)||sentAt>instant(evidence.receivedAt)+1000||typeof sent.changeKey!=='string'||!sent.changeKey)return null;
  const fromOriginal=Math.abs(sentAt-instant(job.accepted_at))<=120000;
  const fromDraft=job.draft_graph_id&&sent.id===job.draft_graph_id&&uuid.test(job.draft_claim_id||'')&&
    sentAt>=instant(job.draft_created_at)-1000;
  if(!fromOriginal&&!fromDraft)return null;
  // Once another copy exists, a delayed failure for the earlier submission does
  // not authorize creating yet another copy.
  if(job.draft_graph_id&&!fromDraft&&instant(job.draft_created_at)>sentAt)return null;
  const path=graph+'/mailFolders/sentitems/messages/'+safeId(sent.id);
  const attachments=await graphJson(path+'/attachments?$select=id,name,contentType,isInline&$top=2',token,deps);
  if(!Array.isArray(attachments.value)||attachments.value.length!==1||attachments['@odata.nextLink'])return null;
  const file=attachments.value[0];
  if(file['@odata.type']!=='#microsoft.graph.fileAttachment'||file.isInline!==false||
    file.name!==job.invoice_number+'.pdf'||file.contentType!=='application/pdf')return null;
  const raw=await deps.request(path+'/attachments/'+safeId(file.id)+'/$value',
    {headers:{Authorization:'Bearer '+token,Prefer:'IdType="ImmutableId"'}});
  if(raw.status===429){const error=Error('throttle');error.retryAfter=retryAfterSeconds(raw);throw error;}
  if(!raw.ok)throw Error('provider');
  const bytes=await boundedBytes(raw.body,job.byte_size);
  if(bytes.length!==job.byte_size||await digest(bytes)!==job.sha256)return null;
  const final=await graphJson(path+'?$select=id,isDraft,changeKey',token,deps);
  if(final.id!==sent.id||final.isDraft!==false||final.changeKey!==sent.changeKey)return null;
  return {...evidence,ndrId:ndr.id,sentId:sent.id,sentAt:sent.sentDateTime,
    previousClaimId:fromDraft?job.draft_claim_id:null};
}

async function prepare(job,deps,previousClaimId=null){
  const response=await prepareOriginalInvoiceResend({mode:'resend',approved:true,loadId:job.load_id,
    documentId:job.document_id,revision:job.revision,sha256:job.sha256,...(previousClaimId?{previousClaimId}:{})},deps);
  return response.json();
}
async function processJob(job,token,call,deps){
  const lease={p_claim_id:job.claim_id,p_lease_id:job.lease_id};
  const finish=(outcome,delay=null)=>call('rr_company_invoice_bounce_finish',{...lease,p_outcome:outcome,p_retry_after:delay});
  try{
    if(job.recovery){
      const draft=await prepare(job,deps,job.recovery.previousClaimId);
      await finish(['ready','previous_sent'].includes(draft.status)?'ready':['stale','denied'].includes(draft.status)?'review':'retry');
      return;
    }
    if(['ready','preparing'].includes(job.draft_status)||job.draft_status==='review'&&job.draft_graph_id){
      const checked=await prepare(job,deps);
      if(checked.status==='ready'){await finish('checked');return;}
      if(checked.status!=='previous_sent'){await finish('retry');return;}
      job.draft_status='sent';
    }
    const since=new Date(Math.max(instant(job.accepted_at)-120000,job.cutoff_at?instant(job.cutoff_at):0)).toISOString();
    const filter="receivedDateTime ge "+since+" and subject eq '"+escapeOdata('Undeliverable: '+title(job.invoice_number))+"'";
    const listed=await graphJson(collectionUrl('inbox',filter,'id,subject,from,sender,receivedDateTime,internetMessageId,body',10),token,deps);
    // A page with more results is an ambiguous batch; the bounded worker does
    // not trawl the mailbox or silently select one of many possible failures.
    if(!Array.isArray(listed.value)||listed.value.length>10||listed['@odata.nextLink']){await finish('review');return;}
    for(const ndr of listed.value){
      const proof=await verifyInvoiceBounce(job,ndr,token,deps);
      if(!proof)continue;
      const stored=await call('rr_company_invoice_bounce_record',{...lease,p_ndr_id:proof.ndrId,
        p_ndr_message_id:proof.ndrMessageId,p_original_message_id:proof.originalMessageId,
        p_sent_id:proof.sentId,p_sent_at:proof.sentAt,p_received_at:proof.receivedAt,
        p_previous_claim_id:proof.previousClaimId});
      if(stored?.status!=='matched')continue;
      const draft=await prepare(job,deps,stored.previousClaimId);
      await finish(['ready','previous_sent'].includes(draft.status)?'ready':['stale','denied'].includes(draft.status)?'review':'retry');
      return;
    }
    await finish('checked');
  }catch(error){
    const delay=error.message==='throttle'?error.retryAfter:null;
    await finish(Number.isFinite(delay)&&delay>86400?'review':'retry',Number.isFinite(delay)&&delay<=86400?delay:null);
  }
}

export async function handleInvoiceBounces(req,deps){
  if(deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project||!deps.getEnv('SUPABASE_SERVICE_ROLE_KEY'))
    return new Response(null,{status:503});
  if(req.method!=='POST')return new Response(null,{status:405,headers:{Allow:'POST'}});
  let ticket;
  try{
    const body=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,512)));
    if(Object.keys(body).length!==1||!hash.test(body.ticket||''))return new Response(null,{status:400});
    ticket=body.ticket;
  }catch{return new Response(null,{status:400});}
  const call=(name,body)=>rpc(name,body,deps);
  try{
    if(await call('rr_company_invoice_bounces_consume_wake',{p_ticket:ticket})!==true)return new Response(null,{status:403});
    let token;
    for(let count=0;count<2;count++){
      const job=await call('rr_company_invoice_bounce_claim',{});
      if(!job)break;
      if(!validJob(job))throw Error('invalid_job');
      try{token??=await officeDraftAccessToken(call,deps);}
      catch{
        await call('rr_company_invoice_bounce_finish',{p_claim_id:job.claim_id,p_lease_id:job.lease_id,
          p_outcome:'retry',p_retry_after:null});
        return new Response(null,{status:503});
      }
      await processJob(job,token,call,deps);
    }
    return new Response(null,{status:204});
  }catch{return new Response(null,{status:503});}
}
