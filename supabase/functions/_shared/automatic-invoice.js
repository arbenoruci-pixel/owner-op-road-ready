import {mailLimit,base64Pdf} from './invoice-mail-budget.js';
import {buildCompanyInvoicePacketCore} from './invoice-packet-core.js';
import {submitPreparedCompanyInvoice} from '../rr-company-packet-send/worker.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
// Match the archive's maximum inline working set in the database RPC.
const sourceLimit=32*1024*1024;
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
function decoded(text,size,mime){
  if(typeof text!=='string'||text.length!==4*Math.ceil(size/3))throw Error('source_changed');
  let raw;
  try{raw=atob(text);}catch{throw Error('source_changed');}
  if(raw.length!==size||btoa(raw)!==text)throw Error('source_changed');
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  if(mime==='application/pdf'&&(!text.startsWith('JVBERi0')||!raw.trimEnd().endsWith('%%EOF')))throw Error('source_changed');
  if(mime==='image/jpeg'&&!(bytes[0]===255&&bytes[1]===216&&bytes[2]===255))throw Error('source_changed');
  if(mime==='image/png'&&![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))throw Error('source_changed');
  return bytes;
}

// Exact reviewed PDFs and JPEG/PNG receipts enter this path. Never alter original bytes.
// Receipt images are embedded losslessly in the combined invoice PDF.
export async function buildAutomaticInvoice(job){
  const input=job?.input;
  if(job?.status!=='claimed'||!uuid.test(job.job_id||'')||!uuid.test(input?.load?.id||'')||
    !input.charges||input.charges.freightCents!==input.load.gross_cents||
    !['none','broker','carrier'].includes(input.charges.lumperDecision)||typeof input.charges.lumperIncluded!=='boolean'||
    !Array.isArray(input.charges.receipts)||(input.charges.revisedRateId!=null&&!uuid.test(input.charges.revisedRateId))||Object.hasOwn(input,'testOnly')||
    input.draft?.packet_status!=null&&input.draft.packet_status!=='none'||
    !Array.isArray(job.files)||job.files.length<2||job.files.length>20)throw Error('invalid_packet');
  const files=new Map(),used=new Set(),sources=[];
  let total=0;
  for(const file of job.files){
    if(!uuid.test(file?.id||'')||files.has(file.id)||!Number.isSafeInteger(file.revision)||file.revision<0||
      typeof file.corrected!=='boolean'||file.corrected&&file.revision===0||!hash.test(file.sha256||'')||
      !Number.isSafeInteger(file.size)||file.size<1||file.backend!=='inline')throw Error('source_changed');
    if(file.mime!=='application/pdf'&&(!['image/jpeg','image/png'].includes(file.mime)||file.corrected||!input.charges.receipts.some(r=>r.docId===file.id)))throw Error('unsupported_document');
    total+=file.size;
    if(total>sourceLimit)throw Error('packet_too_large');
    files.set(file.id,file);
  }
  if(input.charges.lumperDecision==='none'&&input.charges.receipts.length||
    input.charges.lumperDecision==='carrier'&&!input.charges.receipts.length)throw Error('invalid_packet');
  for(const receipt of input.charges.receipts)if(!uuid.test(receipt?.docId||'')||
    receipt.payer!==input.charges.lumperDecision)throw Error('invalid_packet');
  let built;
  try{
    built=await buildCompanyInvoicePacketCore({...input,readFile:async doc=>{
      const current=files.get(doc.id);
      if(!current||used.has(doc.id)||(!current.corrected&&
        (current.sha256!==doc.sha256||current.size!==doc.byte_size||current.mime!==doc.mime_type)))throw Error('source_changed');
      const bytes=decoded(current.bytes,current.size,current.mime);
      if(await digest(bytes)!==current.sha256)throw Error('source_changed');
      used.add(doc.id);
      sources.push({id:doc.id,sha256:doc.sha256,revision:current.revision});
      return {file:new File([bytes],'Reviewed-'+doc.id+({'application/pdf':'.pdf','image/jpeg':'.jpg','image/png':'.png'}[current.mime]),{type:current.mime}),
        corrected:current.corrected,revision:current.revision};
    }},{addPhoto:async(pdf,file)=>{
      const bytes=await file.arrayBuffer();
      const image=file.type==='image/jpeg'?await pdf.embedJpg(bytes):await pdf.embedPng(bytes);
      if(!image.width||!image.height||image.width*image.height>40000000)throw Error('unsupported_document');
      const page=pdf.addPage([612,792]);
      const scale=Math.min(564/image.width,744/image.height);
      const width=image.width*scale,height=image.height*scale;
      page.drawImage(image,{x:(612-width)/2,y:(792-height)/2,width,height});
    }});
  }catch(error){
    if(['source_changed','unsupported_document','packet_too_large'].includes(error?.message))throw error;
    throw Error('invalid_packet');
  }
  if(used.size!==files.size)throw Error('source_changed');
  if(built.file.size>mailLimit)throw Error('packet_too_large');
  const bytes=new Uint8Array(await built.file.arrayBuffer());
  return {loadId:input.load.id,approved:true,number:built.number,date:input.date,
    revision:input.billing.revision,grossCents:input.load.gross_cents,
    freightCents:input.charges.freightCents,totalCents:built.totalCents,
    receipts:input.charges.receipts.map(row=>({...row,reference:row.reference||null})),
    sources,sha256:await digest(bytes),pdf:base64Pdf(bytes)};
}

const knownReasons=new Set(['document_unavailable','source_changed','unsupported_document','packet_too_large',
  'invalid_packet','stale','sender_unavailable','submission_uncertain']);

// The SQL queue owns eligibility, future-only opt-in, immutable approval and
// concurrency. Two deterministic packets per existing mailbox wake; no model.
export async function runAutomaticInvoices({call,lease,request}){
  if(!uuid.test(lease||''))return;
  const seen=new Set();
  for(let n=0;n<2;n++){
    let job;
    try{job=await call('rr_company_auto_invoice_next',{p_lease:lease});}catch{return;}
    if(!job||!uuid.test(job.job_id||'')||seen.has(job.job_id))return;
    seen.add(job.job_id);
    if(job.status==='held')continue;
    if(job.status!=='claimed')return;
    const finish=async(status,reason=null)=>{
      try{return await call('rr_company_auto_invoice_finish',{p_lease:lease,p_job_id:job.job_id,p_status:status,p_reason:reason});}
      catch{return false;}
    };
    let invoice;
    try{invoice=await buildAutomaticInvoice(job);}
    catch(error){await finish('held',knownReasons.has(error?.message)?error.message:'invalid_packet');continue;}
    // Do not retain the inline scans while archiving and submitting the PDF.
    job={job_id:job.job_id};
    const {loadId,approved,pdf,...packet}=invoice;
    let saved;
    try{saved=await call('rr_company_auto_invoice_ready',{p_lease:lease,p_job_id:job.job_id,p_packet:packet,p_pdf:pdf});}
    catch{await finish('held','document_unavailable');continue;}
    if(saved!=='ready'){await finish('held','stale');continue;}
    // This is the same validated archive-before-send path as an owner tap.
    // Its custom claim cannot bypass the SQL automation approval recheck.
    let outcome,claimed=false;
    try{
      const response=await submitPreparedCompanyInvoice(invoice,{call,request},{claim:async p_packet=>{
        const result=await call('rr_company_auto_invoice_send_claim',{p_lease:lease,p_job_id:job.job_id,p_packet});
        claimed=result?.status==='claimed';
        return result;
      }});
      outcome=await response.json();
    }catch{await finish('review','submission_uncertain');continue;}
    if(outcome.status==='accepted')await finish('submitted');
    else if(['ready','held','disabled'].includes(outcome.status))await finish('ready');
    else if(outcome.status==='retry')await finish(claimed?'review':'held',claimed?'document_unavailable':'sender_unavailable');
    else if(['invalid','stale','denied'].includes(outcome.status))await finish('held','stale');
    else await finish('review','submission_uncertain');
  }
}
