import {PDFDocument} from 'pdf-lib';
import {officeAccessToken,portal,project,rpc} from '../_shared/operator-outlook.js';
import {outgoingMailMode} from '../_shared/operator-mail-delivery.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const recipient='ffg@firstlinefundinggroup.com';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const maxBytes=2883584;
const headers={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store',Vary:'Origin'};
const result=(status,code=200)=>Response.json({status},{status:code,headers});
const matches=(v,re)=>typeof v==='string'&&re.test(v);
const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys;
const revision=n=>Number.isSafeInteger(n)&&n>=0;
const cents=n=>Number.isSafeInteger(n)&&n>0;
const title=v=>'Narta Express LLC | Invoice '+v.number+' | Load '+v.number.slice(4);

function validManifest(v){
  if(!shape(v,'approved,date,freightCents,grossCents,loadId,number,pdf,receipts,revision,sha256,sources,totalCents')||
    v.approved!==true||!matches(v.loadId,uuid)||!revision(v.revision)||!matches(v.sha256,hash)||
    !matches(v.number,/^NEX-[A-Za-z0-9._-]{1,60}$/)||!matches(v.date,/^20\d\d-\d\d-\d\d$/)||
    !cents(v.grossCents)||!cents(v.freightCents)||!cents(v.totalCents)||
    !Array.isArray(v.sources)||v.sources.length<2||!Array.isArray(v.receipts))return false;
  const ids=new Set(),hashes=new Set(),local=new Set();
  for(const s of v.sources){
    if(!shape(s,'id,revision,sha256')||!matches(s.sha256,hash)||!revision(s.revision)||
      ids.has(s.id)||hashes.has(s.sha256))return false;
    if(!matches(s.id,uuid)){
      if(typeof s.id!=='string'||!s.id.startsWith('local-')||!uuid.test(s.id.slice(6))||s.revision!==0)return false;
      local.add(s.id);
    }
    ids.add(s.id);
    hashes.add(s.sha256);
  }
  if(ids.size-local.size<2)return false;
  const receipts=new Set(),refs=new Set();
  let total=v.freightCents;
  for(const r of v.receipts){
    if(!(shape(r,'cents,docId,payer,reference,treatment')||shape(r,'cents,docId,payer,treatment'))||
      !ids.has(r.docId)||r.docId===v.sources[0].id||receipts.has(r.docId)||!cents(r.cents))return false;
    receipts.add(r.docId);
    local.delete(r.docId);
    if(r.reference!=null&&r.reference!==''){
      if(!matches(r.reference,/^[\x20-\x7e]{1,64}$/))return false;
      const ref=r.reference.toUpperCase().replace(/[^A-Z0-9]/g,'');
      if(!ref||refs.has(ref))return false;
      refs.add(ref);
    }else r.reference=null;
    if(r.payer==='broker'&&r.treatment==='records')continue;
    if(r.payer!=='carrier'||!['included','reimburse'].includes(r.treatment))return false;
    if(r.treatment==='reimburse')total+=r.cents;
  }
  return !local.size&&total===v.totalCents;
}

// Only the exact owner-approved, single combined PDF is attached. A packet's
// text, headers, target and sender can never be supplied by the mail caller.
async function validatePdf(v){
  if(typeof v.pdf!=='string'||v.pdf.length>4*Math.ceil(maxBytes/3)||!v.pdf.startsWith('JVBERi0'))return false;
  const binary=atob(v.pdf);
  if(binary.length>maxBytes||btoa(binary)!==v.pdf||!binary.trimEnd().endsWith('%%EOF'))return false;
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if(Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')!==v.sha256)return false;
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
  return !pdf.isEncrypted&&pdf.getPageCount()>=v.sources.length+1&&
    pdf.getTitle()===title(v)&&pdf.getAuthor()==='Narta Express LLC'&&
    pdf.getSubject()==='Invoice '+v.number+' | '+v.date+' | USD cents '+v.totalCents;
}

function message(v){
  const notes=[];
  if(v.receipts.some(r=>r.payer==='broker'))notes.push('Broker-paid lumper receipts are included for documentation only. No reimbursement is requested for those receipts.');
  if(v.receipts.some(r=>r.treatment==='included'))notes.push('Lumper charges already covered by the rate confirmation have not been added again.');
  return {
    subject:title(v),
    toRecipients:[{emailAddress:{address:recipient}}],
    body:{contentType:'Text',content:['Hello,','',
      'Attached are invoice '+v.number+', the rate confirmation and the signed delivery documents for load '+v.number.slice(4)+'.',
      ...notes,'','Thank you,','Narta Express LLC'].join('\n')},
    attachments:[{'@odata.type':'#microsoft.graph.fileAttachment',name:v.number+'.pdf',
      contentType:'application/pdf',contentBytes:v.pdf}],
  };
}

export async function handlePacketSend(req,deps){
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
  let v;
  try{
    const bytes=await boundedBytes(req.body,4*1024*1024);
    v=JSON.parse(new TextDecoder().decode(bytes));
    if(!validManifest(v)||!await validatePdf(v))return result('invalid',400);
  }catch{return result('invalid',400);}

  // Draft-first is the default for consumer Hotmail. Legacy clients can
  // continue through their existing on-failure draft recovery path ('retry'),
  // but no direct Graph submission is made and no invoice is recorded.
  // FirstLine needs explicit approval of the new domain before factoring
  // invoices can use the Resend transport. Keep invoice drafts unchanged.
  if(outgoingMailMode(deps.getEnv('RR_MAIL_MODE'))!=='graph')return result('retry');
  const call=(name,body)=>rpc(name,body,deps);
  const {loadId,pdf,approved,...packet}=v;
  let job;
  try{
    job=await call('rr_company_packet_claim',{p_actor:owner,p_load_id:loadId,p_packet:packet});
  }catch{return result('review');}
  // A prior acceptance is not evidence that *this* revision has been sent.
  if(job?.status==='accepted')return result('invoiced');
  if(job?.status!=='claimed')return result(['review','sending','stale','denied','retry','invoiced'].includes(job?.status)?job.status:'review');
  if(!matches(job.claim_id,uuid)||job.invoice_number!==v.number||job.load_number!==v.number.slice(4))return result('review');
  async function finish(status){
    try{
      const saved=await call('rr_company_packet_finish',{p_load_id:loadId,p_claim_id:job.claim_id,p_status:status});
      if(saved===true)return result(status);
    }catch{/* No automatic retry after a missing receipt. */}
    return result('review');
  }
  // Keep the exact reviewed bytes before calling the mail provider. The copy
  // stays private/non-current until the accepted send is committed; refusals
  // therefore keep the existing retry rules and never create another invoice.
  try{
    const stored=await call('rr_company_packet_store',{p_actor:owner,p_load_id:loadId,
      p_claim_id:job.claim_id,p_pdf:pdf});
    if(stored!==true)return finish('retry');
  }catch{return finish('retry');}
  let token;
  try{token=await officeAccessToken(call,deps);}catch{return finish('retry');}
  let response;
  try{
    response=await deps.request('https://graph.microsoft.com/v1.0/me/sendMail',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({message:message(v),saveToSentItems:true})});
  }catch{return finish('review');}
  if(response.status===202)return finish('accepted');
  return finish([400,401,403,413,429].includes(response.status)?'retry':'review');
}
