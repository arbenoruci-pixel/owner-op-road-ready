import {nartaSender,submitNartaMail} from './domain-mail.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const loadNo=/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/;
const office='nartaexpress@hotmail.com';
const steps=Object.freeze({
 ratecon_missing:'Verify the current original RateCon and its load association.',
 temperature_conflict:'Compare the original RateCon and BOL and seek written temperature clarification; do not change settings automatically.',
 appointment_review:'Verify current appointment and safe ETA with the assigned driver.',
 detention_contact:'Check actual check-in, the existing detention timer and written notice.',
 broker_task_unconfirmed:'Review the assigned requirement and ask for confirmation if pending.',
 clearance_pending:'Review required broker release before departure; never bypass clearance.',
 stop_finish_pending:'Check the saved stop and documents before completing the existing workflow.',
 bol_unlinked:'Verify the current stop-linked BOL and any pending or legacy original.',
 pod_unlinked:'Verify the current signed POD and its exact delivery stop.',
 lumper_unapproved:'Verify carrier-paid receipt and approved revised RateCon; avoid double reimbursement.',
 invoice_not_submitted:'Check current invoice submission and paperwork before preparing another packet.',
 factor_receipt_pending:'Reconcile original invoice submission and FirstLine acknowledgment; verify before any resend.',
 payment_deadline:'Review the linked driver settlement, its payout deadline and actual bank payment reference, date and issued balance. Factor funding remains separate.'
});
export function officeOperationsMail(job){
 if(!uuid.test(job?.id||'')||job.recipient!==office||!['urgent','routine'].includes(job.kind)||!Array.isArray(job.cases)||job.cases.length<1||job.cases.length>8)throw Error('invalid_office_notice');
 const seen=new Set(),lines=[];
 for(const row of job.cases){
  if(!uuid.test(row?.caseId||'')||!Number.isSafeInteger(row.episode)||row.episode<1||!loadNo.test(row.loadNumber||'')||!Object.hasOwn(steps,row.ruleCode))throw Error('invalid_office_case');
  const key=row.caseId+':'+row.episode;if(seen.has(key))throw Error('duplicate_office_case');seen.add(key);
  let line='Load #'+row.loadNumber+' — '+steps[row.ruleCode];
  if(row.deadline!=null){if(!Number.isFinite(Date.parse(row.deadline)))throw Error('invalid_review_time');line+=' Review time: '+new Date(row.deadline).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT.';}
  if(row.amountCents!=null){if(!Number.isSafeInteger(row.amountCents)||row.amountCents<0)throw Error('invalid_recorded_amount');if(row.ruleCode!=='payment_deadline')line+=' Recorded amount: $'+(row.amountCents/100).toFixed(2)+' (review; not a confirmed loss).';}
  lines.push(line);
 }
 return {message:{subject:'Narta AI | '+(job.kind==='urgent'?'Priority operations review':'Operations review')+' | '+lines.length+' case(s)',
  body:{contentType:'Text',content:'Hi Narta Express Operations,\n\nThe following current records need review. These are evidence-based suggestions; check the originals before taking action.\n\n'+lines.map((x,i)=>(i+1)+'. '+x).join('\n\n')+'\n\nOpen Company Control → Narta AI → Autonomous Operations. No broker email, invoice, payment, stop or logbook was changed by this notice. Amount categories may overlap.\n\nNarta Express Operations'},
  toRecipients:[{emailAddress:{address:office}}],internetMessageHeaders:[{name:'X-RoadReady-Operations-Notice',value:job.id}]}};
}
export async function dispatchOpsOffice({call,lease,request,send=submitNartaMail,resolveSender=nartaSender}){
 const job=await call('rr_ops_office_claim',{p_lease:lease});if(!job)return;
 let status='failed',providerId=null,submitted=false;
 try{
  const mail=officeOperationsMail(job),sender=await resolveSender(call);submitted=true;
  const result=await send(mail,sender,request,'rr-office-ops-'+job.id);
  if(result?.status===202&&uuid.test(result.providerMessageId||'')){status='accepted';providerId=result.providerMessageId;}
  else if(!result||result.status>=500||[408,409,429].includes(result.status))status='unknown';
 }catch{if(submitted)status='unknown';}
 if(await call('rr_ops_office_finish',{p_lease:lease,p_id:job.id,p_status:status,p_provider_id:providerId})!==true)throw Error('office_notice_record');
}
