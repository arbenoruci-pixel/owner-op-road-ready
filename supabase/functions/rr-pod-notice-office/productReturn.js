import {automaticBrokerMail} from '../_shared/broker-thread-route.js';
import {officePodAttachment} from './attachment.js';
import {nartaEnvelope,nartaFrom,nartaOffice,submitNartaMail} from '../_shared/domain-mail.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};

export async function processProductReturn(call,getSender,deps){
  const job=await call('rr_return_notice_claim',{});
  if(!job||!uuid.test(job.claim_id))return;
  const advance=(p_action,p_provider=null)=>call('rr_return_notice_advance',{p_claim:job.claim_id,p_action,p_provider});
  const {recipient,load_number,delivery,note,id,photos,load_id}=job;
  if(!uuid.test(id)||!uuid.test(load_id)||typeof load_number!=='string'||!load_number.trim()||
     /[\x00-\x1f\x7f]/.test(load_number)||load_number.length>120||
     !Array.isArray(photos)||photos.length>8||!photos.every(x=>uuid.test(x))||
     typeof recipient!=='string'||!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient)||
     [nartaOffice,nartaFrom].includes(recipient))return advance('review');
  const attachments=[];
  let size=0;
  for(const document_id of photos){
    // A missing or oversized photo must never prevent an urgent request for instructions.
    try{
      const {file}=await officePodAttachment({...job,document_id},(_,args)=>call('rr_return_notice_file',args),deps);
      if(!file||!Object.hasOwn(extensions,file.contentType)||size+file.contentBytes.length>19*1024*1024)continue;
      size+=file.contentBytes.length;
      attachments.push({...file,name:'Returned-product-'+(attachments.length+1)+'.'+extensions[file.contentType]});
    }catch{continue;}
  }
  const stop=/^\d{1,3}$/.test(delivery)?' at delivery #'+delivery:' at delivery';
  let mail={message:{
    subject:'Urgent: product return instructions needed | Load #'+load_number,
    body:{contentType:'Text',content:[
      'Hello,','',
      'Our driver reported returned product'+stop+' for load #'+load_number+'.',
      ...(note?['Driver note: '+note]:[]),
      ...(attachments.length?['Attached: '+attachments.length+' product photo(s).']:[]),
      ...(photos.length>attachments.length?['Some photos could not be attached.']:[]),'',
      'Please contact the customer and send written instructions as soon as possible. Should the driver hold the product, return it, or take it to another location? Please confirm any required address, appointment and handling instructions.',
      '','Thank you,','Narta Express LLC','MC 871792'
    ].join('\n')},
    toRecipients:[{emailAddress:{address:recipient}}],
    internetMessageHeaders:[{name:'X-RoadReady-Delivery-Review-Reference',value:id}],attachments
  }};
  let sender;
  try{sender=await getSender();}catch{return advance('retry');}
  try{
    // Closed loads have no active mailbox context. Their pinned broker is rechecked at start.
    if(!job.closed)mail=await automaticBrokerMail(call,mail,{loadId:load_id,jobId:id,event:'pod',recipient},deps);
    nartaEnvelope(mail);
  }catch{return advance('retry');}
  if(await advance('start')!==true)return;
  let sent;
  try{sent=await submitNartaMail(mail,sender,deps.request,'rr-product-return-'+id);}
  catch{return advance('review');}
  if(sent?.status===202&&sent.provider==='resend'&&uuid.test(sent.providerMessageId))
    return advance('submitted',sent.providerMessageId);
  return advance([401,429].includes(sent?.status)?'rejected':'review');
}
