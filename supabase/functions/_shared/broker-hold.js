import {nartaOffice,nartaSender,submitNartaMail} from './domain-mail.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const labels={pickup_arrival:'Pickup arrival',delivery_arrival:'Delivery arrival',pickup_documents:'Loaded / BOL',pod:'POD'};
const reasons={
  no_matching_thread:'Nuk u gjet biseda e brokerit për këtë load.',
  ambiguous_thread:'Ka disa biseda të mundshme për këtë load.',
  unverified_team:'Marrësit e bisedës nuk u verifikuan.',
  incomplete_mailbox:'Kërkimi në Outlook mbeti i paplotë.',
  mailbox_unavailable:'Outlook nuk ishte i disponueshëm gjatë kontrollit.',
  missing_contact:'Mungon adresa e verifikuar e brokerit.',
  previous_part:'Kontrollo cilat pjesë janë dërguar para se të vazhdosh.',
  routing_unavailable:'MyLoad nuk arriti ta verifikojë bisedën.'
};
export function ownerHoldMessage(item){
  if(!uuid.test(item?.jobId)||!uuid.test(item.claim)||!Object.hasOwn(labels,item.event)||
    typeof item.label!=='string'||!Object.hasOwn(reasons,item.reason))throw Error('invalid_hold');
  const clean=v=>String(v??'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,100);
  const number=clean(item.loadNumber),label=clean(item.label);
  if(!number||!label)throw Error('invalid_hold');
  return {message:{
    subject:'[MyLoad] Email në pritje | #'+number+' | '+label,
    body:{contentType:'Text',content:[
      'Arben,', '', 'MyLoad e ndali këtë dërgesë për brokerin.','Load #'+number+' · '+label,
      reasons[item.reason],'',
      'Kontrollo bisedën në Outlook dhe përdor Reply All nëse duhet. Ti vendos a me dërgu email të ri.',
      'Pasi ta trajtosh, hape Company Inbox në MyLoad dhe shtyp “Mark handled manually”. Ky veprim vetëm e mbyll njoftimin.'
    ].join('\n')},
    toRecipients:[{emailAddress:{address:nartaOffice}}],
    internetMessageHeaders:[{name:'X-RoadReady-Broker-Hold',value:item.jobId}]
  }};
}

// A retry only leases an internal alert. It never recreates the held broker message.
export async function dispatchBrokerHold(call,deps,jobId=null,event=null){
  const item=await call('rr_broker_hold_claim',{p_job_id:jobId,p_event:event});
  if(!item)return false;
  const message=ownerHoldMessage(item);
  let provider=null;
  try{
    const result=await submitNartaMail(message,await nartaSender(call),deps.request,
      'rr-broker-hold-'+item.event+'-'+item.jobId);
    if(result?.status===202)provider=result.providerMessageId;
  }finally{
    await call('rr_broker_hold_finish',{p_job_id:item.jobId,p_event:item.event,p_claim:item.claim,p_provider:provider});
  }
  return true;
}
export async function holdForOwner(call,deps,ctx,reason){
  const args={p_load_id:ctx.loadId,p_job_id:ctx.jobId,p_event:ctx.event,
    p_label:ctx.label||labels[ctx.event],p_reason:reason};
  // The unique (job_id, event) makes a lost RPC response safe to retry.
  // Do not retry the broker message or claim an alert that was never saved.
  for(let attempt=0;attempt<2;attempt++){
    let held;
    try{held=await call('rr_broker_hold_record',args);}catch{continue;}
    if(held!==true)continue;
    try{await dispatchBrokerHold(call,deps,ctx.jobId,ctx.event);}
    catch{console.warn('Broker hold saved; office notice pending',ctx.event,ctx.jobId);}
    return true;
  }
  throw Error('broker_hold_not_recorded');
}
