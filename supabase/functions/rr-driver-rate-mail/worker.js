import {rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitDriverRateCopy} from '../_shared/domain-mail.js';
import {originalMailAttachment} from '../_shared/original-mail-attachment.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const empty=status=>new Response(null,{status});
const maxPdf=12*1024*1024;

// Triggered by pg_net with an expiring, single-use ticket. No client-supplied
// addresses, PDFs, load identifiers or templates are accepted.
export async function handleDriverRate(req,deps){
  if(req.method!=='POST')return empty(405);
  const size=Number(req.headers.get('content-length'));
  if(!Number.isSafeInteger(size)||size<1||size>512)return empty(400);
  const input=await req.json().catch(()=>null);
  if(!input||Object.keys(input).length!==2||typeof input.job!=='string'||!uuid.test(input.job)||
     typeof input.ticket!=='string'||!/^([a-f0-9]{64})$/.test(input.ticket))return empty(400);
  const call=(name,body)=>rpc(name,body,deps);
  const step=(action,receipt=null)=>call('rr_driver_rate_mail_step',{
    p_id:input.job,p_ticket:input.ticket,p_action:action,p_receipt:receipt,
  });
  let claimed=false,phase='retry';
  try{
    const job=await step('claim');
    if(!job)return empty(403);
    claimed=true;
    const sender=await nartaSender(call);
    const number=String(job.number).replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,120);
    const revision=job.revision>1?' (revision '+job.revision+')':'';
    const subject='MyLoad | Rate confirmation #'+number+revision;
    const body='Attached is your rate confirmation for load #'+number+revision+'.\n\nYou can also open it in MyLoad using Rate Con PDF.\n\nNarta Express LLC';
    const name='Rate-Con-'+number.replace(/[^a-zA-Z0-9_.-]/g,'_')+'.pdf';
    if(!number||job.mime!=='application/pdf'||!uuid.test(job.document)||!uuid.test(job.load))throw Error('Invalid document');
    const pdf=await originalMailAttachment({...job,name},job.load,job.document,maxPdf,'Rate-Con',deps);
    if(!atob(pdf.contentBytes.slice(0,8)).startsWith('%PDF-'))throw Error('Invalid PDF');
    // Recheck current visibility, assignment, hash and confirmed address
    // after fetching the file, immediately before authorizing the provider call.
    if(await step('send')!==true)return empty(409);
    phase='review';
    const result=await submitDriverRateCopy(job.recipient,subject,body,pdf,sender,deps.request,input.job);
    if(result.status!==202||!result.providerMessageId){
      if(result.status===429||result.status>=500)phase='retry';
      throw Error('Provider did not accept the message');
    }
    if(await step('accepted',result.providerMessageId)!==true)throw Error('Unconfirmed receipt');
    return empty(204);
  }catch{
    // A provider timeout can occur after acceptance. Hold ambiguous sends
    // for review and never blindly replay them.
    if(claimed)await step(phase).catch(()=>{});
    return empty(502);
  }
}
