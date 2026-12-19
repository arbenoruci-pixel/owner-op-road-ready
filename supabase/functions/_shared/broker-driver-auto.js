import {nartaSender,submitNartaMail} from './domain-mail.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const address=/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const loadNumber=/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/;

// Explain why a verified canonical action matters. The reason never comes
// from model output or from a broker-provided recipient or arbitrary command.
export function driverTaskPurpose(action){
  const s=String(action||'').toLowerCase();
  if(s.startsWith('para se me dalë prej shipperit, kontrolloji krejt po-të'))return 'Checking the BOL against the rate confirmation lets the shipper resolve missing orders before departure.';
  if(/\b(?:photos?|pictures?|boxes|cases|cartons)\b/.test(s))return 'These photos help document cargo condition and satisfy the broker’s current evidence request, protecting the driver and Narta Express if a claim or shortage is disputed.';
  if(/\blumper\b/.test(s))return 'The receipt and verified payer help recover eligible carrier-paid costs and prevent duplicate billing.';
  if(/\b(?:bills|bol|pod|paperwork)\b/.test(s))return 'The original paperwork helps prove what was picked up or delivered and supports accurate billing.';
  if(/\b(?:check-out|check-in|loading completion)\b/.test(s))return 'The actual facility event helps dispatch give accurate updates and preserve evidence of any waiting time.';
  return 'This task supports the current broker requirement and helps dispatch document the shipment accurately.';
}

// Only a lease-bound database claim can supply the recipient and exact
// approved requirement. The model never selects a recipient or mail body.
export function driverRequirementMail(job){
  if(!uuid.test(job?.id||'')||!address.test(job.recipient||'')||!loadNumber.test(job.loadNumber||'')||
     !['pickup','delivery'].includes(job.phase)||typeof job.action!=='string'||!job.action.trim()||job.action.length>500||
     /[\r\n\x00-\x1f]/.test(job.action))throw Error('invalid_driver_notice');
  if(job.phase==='pickup'&&job.action.startsWith('Para se me dalë prej shipperit, kontrolloji krejt PO-të')){
    const body=job.action.replace(/(\d+ PO: )([\d, ]+)\./,(_,label,items)=>'\n\n'+label.trim()+'\n'+items.split(', ').join('\n')+'\n\n');
    return {message:{
      subject:'[MyLoad] Kontrolloji PO-të para nisjes | #'+job.loadNumber,
      body:{contentType:'Text',content:['Shihe këtë mesazh kur të jesh i ndalur.',body.trim(),'Konfirmoje kontrollin në MyLoad. Për çdo mospërputhje kontakto dispeçerin.', 'Narta Express LLC'].join('\n\n')},
      toRecipients:[{emailAddress:{address:job.recipient}}],
      internetMessageHeaders:[{name:'X-RoadReady-Driver-Requirement',value:job.id}]
    }};
  }
  return {message:{
    subject:'[MyLoad] New '+job.phase+' requirement | Load #'+job.loadNumber,
    body:{contentType:'Text',content:[
      'A new broker requirement was identified for your assigned load #'+job.loadNumber+'.',
      'WHAT TO DO: '+job.action,
      'WHY IT MATTERS: '+driverTaskPurpose(job.action),
      'WHEN: Follow the stated timing. Read and respond only when safely stopped.',
      'Confirm the requested task in MyLoad when done. If the facility restricts the request, the task conflicts with the current RateCon/BOL, or you cannot safely complete it, contact dispatch and preserve the actual evidence.',
      'This internal Narta AI operations notice does not authorize payments, changes to the shipment, external email or unsafe work. Dispatch handles broker communication.',
      'Narta Express LLC'
    ].join('\n\n')},
    toRecipients:[{emailAddress:{address:job.recipient}}],
    internetMessageHeaders:[{name:'X-RoadReady-Driver-Requirement',value:job.id}]
  }};
}

export async function dispatchDriverRequirements({call,lease,request,send=submitNartaMail,resolveSender=nartaSender}){
  await call('rr_broker_driver_auto_prepare',{p_lease:lease});
  let sender;
  for(let i=0;i<4;i++){
    const job=await call('rr_broker_driver_auto_claim',{p_lease:lease});
    if(!job)return;
    let status='failed',providerId=null,submitted=false;
    try{
      const mail=driverRequirementMail(job);
      sender ||= await resolveSender(call);
      submitted=true;
      const response=await send(mail,sender,request,'rr-driver-requirement-'+job.id);
      if(response?.status===202&&uuid.test(response.providerMessageId||'')){
        status='accepted';providerId=response.providerMessageId;
      }else if(!response||response.status>=500||response.status===408||response.status===409||response.status===429){
        status='unknown';
      }
    }catch{
      // A lost provider response may already have sent the email. Never retry.
      if(submitted)status='unknown';
    }
    const saved=await call('rr_broker_driver_auto_finish',{p_lease:lease,p_id:job.id,p_status:status,p_provider_id:providerId});
    if(saved!==true)throw Error('driver_notice_record');
  }
}
