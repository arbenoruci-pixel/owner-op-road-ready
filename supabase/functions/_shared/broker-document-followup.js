import {nartaSender,submitNartaMail,nartaEnvelope} from './domain-mail.js';
import {validateThread} from './broker-thread.js';
import {senderMatches,subjectMatches,approvedOrderAlias,aliasTeamMatches} from './broker-identity.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const docRequest=/^(?:please (?:send|share|provide|forward|resend)(?: us)?|(?:can|could|would) you (?:please )?(?:send|share|provide|forward|resend)(?: us)?|we (?:still )?need) (?:the |a |your )?(?:signed |clean |delivery |pickup )?(POD|BOL|proof of delivery|bill of lading)(?: (?:here|again|please))?[.!?]?$/i;
// A classification alone never authorizes email. Accept only an explicit
// current request. Ignore quoted history, links, instructions for other actions.
export function requestedDocument(body,sender){
 const raw=String(body??'').replace(/\r\n?/g,'\n').trim();
 if(!raw||raw.length>24000)return null;
 let candidate;
 if(/latest message from/i.test(raw)){
   if(!/^chain[a-z0-9]*@langelogistics\.com$/i.test(sender||'')||!/latest message from\s*team member\b/i.test(raw))return null;
   const lines=raw.split('\n').map(x=>x.trim());
   const fresh=lines.filter(x=>/Team Member\s+New\b/i.test(x));
   if(fresh.length!==1)return null;
   candidate=fresh[0].replace(/^.*?Team Member\s+New\s*/i,'').replace(/\s+\d{1,2}:\d{2}\s*(?:AM|PM)\s*[ECMP][SD]T\s*\|?$/i,'').trim();
 }else{
   const lines=raw.split('\n').map(x=>x.trim()).filter(Boolean);
   // Allow a greeting, exact request, and a brief thanks; anything else
   // including quoted replies or alternative destinations holds for review.
   const content=lines.filter(x=>!/^(?:hi(?: team| all)?|hello(?: team)?|good (?:morning|afternoon|evening)|thank(?:s| you)(?: very much)?)[,.! ]*$/i.test(x));
   if(content.length!==1)return null;
   candidate=content[0];
 }
 candidate=candidate.replace(/^(?:hi(?: team| all)?|good (?:morning|afternoon|evening)),\s*/i,'').trim();
 const m=docRequest.exec(candidate);
 if(!m)return null;
 return /^(?:POD|proof of delivery)$/i.test(m[1])?'pod':'bol';
}
const addr=address=>({emailAddress:{address}});
const ct=t=>new Date(t).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT';
export async function followupMail(job,requestSender){
 if(!uuid.test(job?.id||'')||job.status!=='claimed'||!['pod','bol'].includes(job.kind)||!/^[a-z0-9][a-z0-9._/-]{1,59}$/i.test(job.loadNumber)||!Number.isFinite(Date.parse(job.originalAt))||job.route?.mode!=='thread')throw Error('unverified_context');
 const thread=validateThread(job.route.thread);
 const alias=approvedOrderAlias(job.loadNumber,job.recipient,job.mailAlias);
 const aliasMatches=alias&&thread.source==='active_exchange'&&subjectMatches(thread.subject,alias)&&
   aliasTeamMatches(job.loadNumber,[...thread.to,...thread.cc]);
 if(!thread.conversationId||!(subjectMatches(thread.subject,job.loadNumber)||aliasMatches)||
    !senderMatches(thread.sender,job.recipient)||!(Date.parse(job.originalAt)<Date.parse(job.requestedAt)))throw Error('unverified_thread');
 if(!senderMatches(requestSender,job.recipient)||![job.recipient,...thread.to,...thread.cc].includes(requestSender)||
    !thread.to.every(a=>senderMatches(a,job.recipient))||
    !thread.cc.every(a=>senderMatches(a,job.recipient)||
      (thread.source==='active_exchange'&&a===job.driverEmail)))throw Error('unverified_team');
 if(!Array.isArray(job.files)||job.files.length<1||job.files.length>12)throw Error('document_unavailable');
 const attachments=[];let total=0;const ids=new Set();
 for(const f of job.files){
   if(!uuid.test(f?.id||'')||ids.has(f.id)||!Number.isSafeInteger(f.size)||f.size<1||typeof f.bytes!=='string'||f.bytes.length!==4*Math.ceil(f.size/3)||!/^[0-9a-f]{64}$/.test(f.sha256||''))throw Error('document_unavailable');
   const raw=atob(f.bytes);total+=raw.length;
   const pdf=f.mime==='application/pdf'&&raw.startsWith('%PDF-')&&raw.trimEnd().endsWith('%%EOF');
   const image=job.kind==='bol'&&(
     (f.mime==='image/jpeg'&&raw.startsWith('\xff\xd8\xff')&&raw.endsWith('\xff\xd9'))||
     (f.mime==='image/png'&&raw.startsWith('\x89PNG\r\n\x1a\n')&&raw.endsWith('IEND\xaeB\x60\x82')));
   if((!pdf&&!image)||raw.length!==f.size||total>5000000||btoa(raw)!==f.bytes)throw Error('document_unavailable');
   const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
   if(hash!==f.sha256)throw Error('document_changed');
   ids.add(f.id);
   const ext=pdf?'pdf':f.mime==='image/jpeg'?'jpg':'png';
   const safeName=job.kind.toUpperCase()+'-'+job.loadNumber.replace(/[^a-z0-9_-]/ig,'_')+'-'+String(attachments.length+1).padStart(2,'0')+'.'+ext;
   attachments.push({name:safeName,contentType:f.mime,contentBytes:f.bytes});
 }
 const name=job.kind.toUpperCase();
 const proof='Our records show the original '+name+' email was submitted on '+ct(job.originalAt)+' to '+job.recipient+'.';
 const msg={message:{subject:'Re: Load '+job.loadNumber+' | '+name,body:{contentType:'Text',content:'Hi team,\n\nPlease find the '+name+' for load '+job.loadNumber+' attached again. '+proof+' Please confirm receipt.\n\nThank you,\nNarta Express LLC'},toRecipients:[addr(job.recipient)],attachments,roadReadyBrokerThread:thread,
 internetMessageHeaders:[{name:job.kind==='pod'?'X-RoadReady-Delivery-Review-Reference':'X-RoadReady-BOL-Reference',value:job.id}]}};
 nartaEnvelope(msg);return msg;
}
export async function dispatchDocumentFollowup({call,lease,item,body,request,verify,send=submitNartaMail,resolveSender=nartaSender}){
 const kind=requestedDocument(body,item.sender);
 if(!kind)return;
 const job=await call('rr_broker_document_followup_claim',{p_lease:lease,p_load_id:item.loadId,p_message_id:item.messageId,p_kind:kind});
 if(!job||!uuid.test(job.id||'')||job.kind!==kind||job.loadNumber!==item.loadNumber)return;
 async function finish(status,providerId,reason){
   try{return await call('rr_broker_document_followup_finish',{p_lease:lease,p_id:job.id,p_status:status,p_provider_id:providerId,p_reason:reason})===true;}
   catch{return false;}
 }
 let state=job.status,reason=job.reason;
 if(state==='claimed'){
   let mail,sender;
   try{
     reason='document_or_sender_unverified';
     mail=await followupMail(job,item.sender);
     sender=await resolveSender(call);
     if(!sender)throw Error('sender_unverified');
     reason='mailbox_or_prior_send_review';
     if(typeof verify!=='function'||await verify(item,job)!==true)throw Error('review_needed');
   }catch{
     state=await finish('held',null,reason)?'held':'unknown';
   }
   if(state==='claimed'){
     // A failed receipt write is uncertain, never permission to submit twice.
     let result;
     try{result=await send(mail,sender,request,'rr-document-followup-'+job.id);}catch{}
     if(result?.status===202&&uuid.test(result.providerMessageId||'')){
       if(await finish('accepted',result.providerMessageId,null))return;
       reason='receipt_not_recorded';
     }else reason='submission_uncertain';
     await finish('unknown',null,reason);
     state='unknown';
   }
 }
 if(state==='held'&&reason==='already_attempted')return;
 if(['held','unknown'].includes(state)&&/^[a-z0-9][a-z0-9._/-]{1,59}$/i.test(job.loadNumber||'')){
   const action=state==='unknown'?'Submission could not be confirmed. Check the sender receipt before replying. Do not resend automatically.':
     reason==='mailbox_or_prior_send_review'?'Check Outlook for an existing reply and verify the request before sending.':
     'Automatic follow-up was held. Verify the broker team, saved document and original send before replying.';
   try{await send({message:{subject:'RoadReady | Document follow-up review | Load '+job.loadNumber,
     body:{contentType:'Text',content:'A broker requested the '+kind.toUpperCase()+' for load '+job.loadNumber+'. '+action+' Reference: '+job.id},
     toRecipients:[addr('nartaexpress@hotmail.com')]}},await resolveSender(call),request,'rr-followup-office-'+job.id);}catch{/* The office tracker keeps held and uncertain attempts visible. */}
 }
}
