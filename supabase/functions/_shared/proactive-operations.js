import {automaticBrokerMail} from './broker-thread-route.js';
import {nartaSender,submitNartaMail} from './domain-mail.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const email=/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const loadNo=/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/;
const safeText=v=>typeof v==='string'&&v.trim()&&v.length<=500&&!/[\r\n\x00-\x1f]/.test(v);
const safeName=v=>typeof v==='string'&&v.trim().length>=2&&v.length<=100&&/^[\p{L}][\p{L} .'-]*$/u.test(v);

export function proactiveOperationsMessage(job){
 if(!uuid.test(job?.id||'')||!email.test(job.recipient||'')||!loadNo.test(job.loadNumber||''))throw Error('invalid_proactive_job');
 let subject,body;
 if(job.kind==='broker_driver_name'){
  if(!safeName(job.driverName)||job.action!=null)throw Error('invalid_driver_name_reply');
  subject='Load #'+job.loadNumber+' | Assigned driver';
  body='Hello,\n\nThe assigned driver for load #'+job.loadNumber+' is '+job.driverName.trim()+'.\n\nThank you,\nNarta Express LLC';
 }else{
  subject='MyLoad reminder | Load #'+job.loadNumber;
  let action;
  if(job.kind==='requirement_reminder'){
   if(!safeText(job.action))throw Error('invalid_requirement_reminder');
   action='I do not see your confirmation of this assigned broker requirement in MyLoad:\n'+job.action;
  }else if(job.kind==='pickup_progress'||job.kind==='delivery_progress'){
   if(job.action!=null)throw Error('invalid_progress_reminder');
   action='The '+(job.kind==='pickup_progress'?'loading':'unloading')+' step is recorded, but MyLoad does not yet show completion of this stop. Please review the saved checklist and required paperwork, photos or clearance for this stop.';
  }else throw Error('invalid_proactive_kind');
  body='Hi,\n\n'+action+'\n\nIf you already completed it, check the saved status or tell dispatch so we can reconcile it. If it is still pending, finish the applicable steps when safely stopped. Do not upload or send duplicates. If waiting for approval or unable to complete the task safely, contact dispatch.\n\nThis helps preserve the evidence, avoid avoidable penalties and protect you and Narta Express.\n\nNarta Express Operations';
 }
 return {message:{subject,body:{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:job.recipient}}],
  internetMessageHeaders:[{name:job.kind==='broker_driver_name'?'X-RoadReady-Broker-Driver-Name':'X-RoadReady-Proactive-Operations',value:job.id}]}};
}
export async function dispatchProactiveOperations({call,lease,request,brokerMailbox,send=submitNartaMail,resolveSender=nartaSender}){
 await call('rr_proactive_prepare',{p_lease:lease});
 let sender;
 for(let i=0;i<3;i++){
  const job=await call('rr_proactive_claim',{p_lease:lease});if(!job)return;
  let status='failed',providerId=null,submitted=false;
  try{
   let message=proactiveOperationsMessage(job);
   if(job.kind==='broker_driver_name'){
     if(!uuid.test(job.loadId))throw Error('invalid_load');
     message=await automaticBrokerMail(call,message,{loadId:job.loadId,jobId:job.id,event:'pickup_documents',
       label:'Driver name',recipient:job.recipient},{request,brokerMailbox});
   }
   sender||=await resolveSender(call);
   submitted=true;
   const result=await send(message,sender,request,'rr-proactive-'+job.id);
   if(result?.status===202&&uuid.test(result.providerMessageId||'')){status='accepted';providerId=result.providerMessageId;}
   else if(!result||result.status>=500||[408,409,429].includes(result.status))status='unknown';
  }catch{if(submitted)status='unknown';}
  if(await call('rr_proactive_finish',{p_lease:lease,p_id:job.id,p_status:status,p_provider_id:providerId})!==true)throw Error('proactive_result_record');
 }
}
