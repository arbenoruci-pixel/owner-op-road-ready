import {nartaSender,submitNartaMail} from './domain-mail.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const address=/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const loadNumber=/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/;

// Only a lease-bound database claim can supply the recipient and exact
// approved requirement. The model never selects a recipient or mail body.
export function driverRequirementMail(job){
  if(!uuid.test(job?.id||'')||!address.test(job.recipient||'')||!loadNumber.test(job.loadNumber||'')||
     !['pickup','delivery'].includes(job.phase)||typeof job.action!=='string'||!job.action.trim()||job.action.length>500||
     /[\r\n\x00-\x1f]/.test(job.action))throw Error('invalid_driver_notice');
  return {message:{
    subject:'[MyLoad] New '+job.phase+' requirement | Load #'+job.loadNumber,
    body:{contentType:'Text',content:[
      'A new broker requirement was identified for your assigned load #'+job.loadNumber+'.',
      job.action,
      'Open MyLoad to review the requirement. If it conflicts with the rate confirmation or current conditions, contact dispatch before acting.',
      'This is an automated operations notice. It does not authorize payments or changes to the shipment.',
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
