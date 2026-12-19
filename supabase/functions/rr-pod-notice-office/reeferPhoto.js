import {automaticBrokerMail} from '../_shared/broker-thread-route.js';
import {officePodAttachment} from './attachment.js';
import {nartaEnvelope,nartaFrom,nartaOffice,submitNartaMail} from '../_shared/domain-mail.js';
import {needsArrivalTemperaturePhoto} from '../_shared/reefer-request.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};

// A server-issued claim is the sole source of the load, stop, file and recipient.
// Never expand a recipient list from a forwarded conversation or BOL instructions.
export async function processReeferPhoto(call,getSender,deps) {
  const job=await call('rr_reefer_photo_claim',{});
  if(!job)return;
  const {claim_id,document_id,recipient,load_number,load,stop}=job;
  if(!uuid.test(claim_id)||!uuid.test(document_id))return;
  const advance=(p_action,p_provider_id=null)=>call('rr_reefer_photo_advance',{
    p_document:document_id,p_claim:claim_id,p_action,p_provider_id
  });
  if(!uuid.test(job.load_id)||!needsArrivalTemperaturePhoto(load,stop)||
     typeof load_number!=='string'||!load_number.trim()||load_number.length>120||/[\x00-\x1f\x7f]/.test(load_number)||
     typeof recipient!=='string'||!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient)||
     [nartaOffice,nartaFrom].includes(recipient))return advance('review');
  let original,sender;
  try{
    original=await officePodAttachment(job,async(_,args)=>{
      const file=await call('rr_reefer_photo_file',args);
      if(file?.backend!=='database'||!Object.hasOwn(extensions,file.mime)||file.size>2900000||
         file.sha256!==job.sha256)return null;
      return file;
    },deps);
    if(!original.file)return advance('review');
    sender=await getSender();
  }catch{return advance('retry');}
  const file=original.file;
  let mail={message:{
    subject:'Reefer temperature at pickup | Load #'+load_number,
    body:{contentType:'Text',content:[
      'Hello,','',
      'Attached is the reefer display photo taken for pickup on load #'+load_number+'.','',
      'Narta Express LLC','MC 871792'
    ].join('\n')},
    toRecipients:[{emailAddress:{address:recipient}}],
    internetMessageHeaders:[{name:'X-RoadReady-Pickup-Reference',value:document_id}],
    attachments:[{...file,name:'Reefer-temperature.'+extensions[file.contentType]}]
  }};
  try{
    mail=await automaticBrokerMail(call,mail,{loadId:job.load_id,jobId:document_id,event:'pickup_documents',recipient,label:'Reefer photo'},deps);
    nartaEnvelope(mail);
  }catch{return advance('review');}
  // Commit the send boundary before contacting the provider. A timeout past
  // this boundary is never an instruction to send another copy.
  if(await advance('start')!==true)return;
  let sent;
  try{sent=await submitNartaMail(mail,sender,deps.request,'rr-reefer-'+document_id);}
  catch{return advance('review');}
  if(sent?.status===202&&sent.provider==='resend'&&uuid.test(sent.providerMessageId))
    return advance('submitted',sent.providerMessageId);
  if([401,429].includes(sent?.status))return advance('rejected_retry');
  if([400,403,404,413,422].includes(sent?.status))return advance('failed');
  return advance('review');
}
