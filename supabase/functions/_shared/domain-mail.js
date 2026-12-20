// RoadReady outbound mail: verified Narta domain via Resend.
// Secret is fetched by the service-role RPC from Supabase Vault. Resend 200 = submitted, not delivered.
import {validateThread} from './broker-thread.js';
export const nartaFrom='docs@nartaexpress.com';
export const nartaOffice='nartaexpress@hotmail.com';
const endpoint='https://api.resend.com/emails';
const reEmail=/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const reKey=/^[a-zA-Z0-9:_-]{8,200}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const mime=new Set(['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif']);

function address(v){
 const raw=v?.emailAddress?.address;
 if(typeof raw!=='string')throw Error('invalid_recipient');
 const s=raw.trim().toLowerCase();
 if(s.length>254||!reEmail.test(s))throw Error('invalid_recipient');
 return s;
}
export function nartaEnvelope(input){
 const source=typeof input==='string'?JSON.parse(input):input;
 const m=source?.message||source;
 if(!m||!Array.isArray(m.toRecipients)||m.toRecipients.length!==1)throw Error('invalid_message');
 const direct=address(m.toRecipients[0]);
 const thread=m.roadReadyBrokerThread===undefined?null:validateThread(m.roadReadyBrokerThread);
 // Preserve the rate confirmation's verified assigned broker in every send.
 const to=thread?[...new Set([direct,...thread.to])]:[direct];
 const cc=[...(thread?.cc||[]),...(Array.isArray(m.ccRecipients)?m.ccRecipients.map(address):[])];
 const bcc=Array.isArray(m.bccRecipients)?m.bccRecipients.map(address):[];
 if(cc.length+bcc.length>8)throw Error('too_many_copies');
 const originalSubject=m.subject,subject=thread?thread.subject:originalSubject,body=m.body;
 // Sign-in and invitation links contain authentication secrets: never copy them
 // to the office mailbox or to any CC/BCC address.
 const privateAuth=originalSubject==='Your RoadReady sign-in code'||originalSubject==='Invitation to MyLoad Company Control';
 const brokerUpdate=m.internetMessageHeaders?.some(h=>/^X-RoadReady-(?:(?:Pickup|BOL|Delivery-Review|Arrival|Broker-Arrival)-Reference|Lumper-Request|Broker-Driver-Name)$/.test(h.name));
 if(thread&&(privateAuth||direct===nartaOffice||!brokerUpdate))throw Error('invalid_thread_scope');
 if(brokerUpdate&&(!thread||thread.source==='confirmed_arrival'||!thread.messageId||!thread.conversationId))
   throw Error('broker_thread_required');
 if(privateAuth&&(cc.length>0||bcc.length>0||(m.attachments||[]).length>0))throw Error('private_auth_copies');
 const copies=privateAuth?[]:[...new Set([...cc,...(to.includes(nartaOffice)?[]:[nartaOffice])])].filter(a=>!to.includes(a));
 const hidden=privateAuth?[]:[...new Set(bcc.filter(a=>!to.includes(a)&&a!==nartaOffice&&!copies.includes(a)))];
 if(to.length+copies.length+hidden.length>11)throw Error('too_many_recipients');
 if(typeof subject!=='string'||!subject.trim()||subject.length>250||/[\r\n\x00-\x1f]/.test(subject)||
    body?.contentType?.toLowerCase()!=='text'||typeof body.content!=='string'||body.content.length>48000)
   throw Error('invalid_content');
 const custom=m.internetMessageHeaders;
 let safeHeaders;
 if(custom!==undefined){
   if(!Array.isArray(custom)||custom.length>8)throw Error('invalid_headers');
   safeHeaders={};
   for(const entry of custom){
     if(typeof entry?.name!=='string'||!/^X-RoadReady-[A-Za-z0-9-]{1,80}$/.test(entry.name)||
        typeof entry.value!=='string'||entry.value.length>180||/[\r\n\x00-\x1f]/.test(entry.value)||
        Object.hasOwn(safeHeaders,entry.name))throw Error('invalid_headers');
     safeHeaders[entry.name]=entry.value;
   }
 }
 if(thread)safeHeaders={...safeHeaders,'In-Reply-To':thread.internetMessageId,References:thread.internetMessageId};
 const files=m.attachments||[];
 if(!Array.isArray(files)||files.length>30)throw Error('too_many_attachments');
 const paperwork=!!(safeHeaders?.['X-RoadReady-Pickup-Reference']||
   safeHeaders?.['X-RoadReady-Delivery-Review-Reference']||safeHeaders?.['X-RoadReady-Arrival-Reference']);
 const encodedLimit=paperwork?24_100_000:19*1024*1024;
 let total=0;
 const attachments=files.map(f=>{
   if(!f||typeof f.name!=='string'||!f.name.trim()||f.name.length>180||/[\\/\x00-\x1f]/.test(f.name)||
      !mime.has(f.contentType)||typeof f.contentBytes!=='string'||
      f.contentBytes.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(f.contentBytes))
     throw Error('invalid_attachment');
   total+=f.contentBytes.length;
   if(total>encodedLimit)throw Error('packet_too_large');
   return {filename:f.name,content:f.contentBytes};
 });
 if(new Set(attachments.map(f=>f.filename)).size!==attachments.length)throw Error('duplicate_filename');
 return {from:'Narta Express LLC <'+nartaFrom+'>',to,
   ...(copies.length?{cc:copies}:{}),...(hidden.length?{bcc:hidden}:{}),reply_to:nartaOffice,subject,text:body.content,
   ...(attachments.length?{attachments}:{}),...(safeHeaders?{headers:safeHeaders}:{})};
}
export async function nartaSender(call){
 const g=await call('rr_company_resend_invoice_grant',{});
 if(g?.enabled!==true||g.sender!==nartaFrom||typeof g.key!=='string'||!/^re_[a-zA-Z0-9_-]{12,}$/.test(g.key))
   throw Error('domain_sender_unavailable');
 return g;
}
export async function submitNartaMail(mail,sender,request,idempotencyKey){
 return submitEnvelope(nartaEnvelope(mail),sender,request,idempotencyKey);
}

// Only the assigned driver's own copy. Keep office-copy and thread rules for all other mail.
export async function submitDriverRateCopy(recipient,subject,text,pdf,sender,request,jobId){
 if(!uuid.test(jobId)||pdf?.contentType!=='application/pdf')throw Error('invalid_driver_copy');
 const envelope=nartaEnvelope({
   toRecipients:[{emailAddress:{address:recipient}}],subject,body:{contentType:'Text',content:text},attachments:[pdf],
 });
 if(envelope.to[0]===nartaOffice||envelope.to[0]===nartaFrom)throw Error('invalid_driver_recipient');
 delete envelope.cc;
 return submitEnvelope(envelope,sender,request,'rr-driver-rate-'+jobId);
}

async function submitEnvelope(envelope,sender,request,idempotencyKey){
 if(sender?.enabled!==true||sender.sender!==nartaFrom||typeof sender.key!=='string'||
    !/^re_[a-zA-Z0-9_-]{12,}$/.test(sender.key))throw Error('domain_sender_unavailable');
 if(typeof idempotencyKey!=='string'||!reKey.test(idempotencyKey))throw Error('invalid_idempotency');
 let response;
 try{
   response=await request(endpoint,{method:'POST',redirect:'error',
     headers:{Authorization:'Bearer '+sender.key,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},
     body:JSON.stringify(envelope)});
 }catch{throw Error('delivery_unknown');}
 if(response.status!==200&&response.status!==201)return response;
 let receipt;
 try{receipt=await response.json();}catch{throw Error('delivery_unknown');}
 if(typeof receipt?.id!=='string'||!uuid.test(receipt.id))throw Error('delivery_unknown');
 return {status:202,provider:'resend',providerMessageId:receipt.id};
}
