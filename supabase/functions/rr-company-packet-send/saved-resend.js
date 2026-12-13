// Saved-invoice recovery reuses the fixed provider routing. Never generate a new invoice.
import {submitSavedFactoringInvoice} from '../_shared/resend-invoice.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hash=/^[0-9a-f]{64}$/;
const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys;
export function validSavedResend(v){
  return shape(v,'approved,documentId,loadId,mode,rate,revision,sha256')&&v.mode==='resend_saved'&&v.approved===true&&
    uuid.test(v.loadId||'')&&uuid.test(v.documentId||'')&&hash.test(v.sha256||'')&&Number.isSafeInteger(v.revision)&&v.revision>0&&
    (v.rate===null||(shape(v.rate,'id,revision,sha256')&&uuid.test(v.rate.id||'')&&hash.test(v.rate.sha256||'')&&
      Number.isSafeInteger(v.rate.revision)&&v.rate.revision>0));
}
async function verifiedPdf(pdf,expected){
  if(typeof pdf!=='string'||!hash.test(expected||'')||pdf.length>4194304)return null;
  const encoded=pdf.replace(/[\r\n]/g,'');
  if(!encoded.startsWith('JVBERi0')||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return null;
  const binary=atob(encoded);const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
  const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  return sha===expected&&binary.trimEnd().endsWith('%%EOF')?encoded:null;
}
export async function handleSavedInvoiceResend(v,{owner,call,request,result}){
  if(!validSavedResend(v))return result('invalid',400);
  let transport,job;
  try{transport=await call('rr_company_resend_invoice_grant',{});}catch{return result('retry');}
  if(transport?.enabled!==true||transport.sender!=='docs@nartaexpress.com')return result('retry');
  try{job=await call('rr_company_saved_domain_resend_claim',{p_actor:owner,p_load_id:v.loadId,
    p_document_id:v.documentId,p_revision:v.revision,p_sha256:v.sha256,p_rate:v.rate});}
  catch{return result('review');}
  if(job?.status!=='claimed')return result(['submitted','review','stale','denied','too_large'].includes(job?.status)?job.status:'review');
  if(!uuid.test(job.claimId||''))return result('review');
  async function finish(status,providerId=null){
    try{if(await call('rr_company_saved_domain_resend_finish',{p_load_id:v.loadId,p_claim_id:job.claimId,
      p_status:status,p_provider_message_id:providerId})===true)return result(status,200,status==='submitted'?{provider:'resend',deliveryStatus:'submitted'}:{});}
    catch{/* Claim remains held. Never retry an uncertain send. */}
    return result('review');
  }
  try{
    if(job.sha256!==v.sha256||!/^NEX-[A-Za-z0-9._-]{1,60}$/.test(job.number||'')||
      !Number.isSafeInteger(job.amountCents)||job.amountCents<=0)return finish('review');
    const pdf=await verifiedPdf(job.pdf,job.sha256);
    const rate=job.rate==null?null:await verifiedPdf(job.rate.pdf,job.rate.sha256);
    if(!pdf||(job.rate!=null&&(!rate||job.rate.sha256!==v.rate?.sha256)))return finish('review');
    const receipt=await submitSavedFactoringInvoice({number:job.number,amountCents:job.amountCents,pdf,rate},transport,job.claimId,request);
    return finish('submitted',receipt.messageId);
  }catch{return finish('review');}
}
