import {nartaFrom,nartaOffice,nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {rpc} from '../_shared/operator-outlook.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validId=id=>typeof id==='string'&&uuid.test(id);
const reply=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});

// pg_net supplies only a single-use ticket. Keep both the stream and the JSON
// shape bounded, including duplicate keys and requests without Content-Length.
async function readTicket(req){
  if(!req.body||Number(req.headers.get('content-length'))>512)return null;
  const reader=req.body.getReader(),bytes=new Uint8Array(512);
  let n=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(n+value.byteLength>bytes.length)return null;
      bytes.set(value,n);n+=value.byteLength;
    }
    const body=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n));
    return /^\s*\{\s*"ticket"\s*:\s*"([0-9a-f]{64})"\s*\}\s*$/.exec(body)?.[1]||null;
  }finally{await reader.cancel().catch(()=>{});}
}

function references(values){
  if(!Array.isArray(values)||values.some(v=>typeof v!=='string'||!/[0-9]/.test(v)||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/.test(v)))throw Error('invalid_po_list');
  return [...new Set(values)];
}

export function pickupPoAlertMail(job){
  if(!validId(job?.id)||job.office!==nartaOffice||!['missing','unclear'].includes(job.status)||
    typeof job.recipient!=='string'||job.recipient.length>254||
    !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(job.recipient)||
    [nartaOffice,nartaFrom].includes(job.recipient.toLowerCase())||
    typeof job.loadNumber!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,59}$/.test(job.loadNumber))
    throw Error('invalid_po_alert');
  const expected=references(job.expected),found=new Set(references(job.found));
  const missing=references(job.missing),extra=references(job.extra);
  const unclear=job.status==='unclear';
  const matched=expected.filter(v=>found.has(v)).length;
  const lines=[
    'Para se të dalësh prej shipperit, kontrolloji të gjitha faqet e BOL-it për load #'+job.loadNumber+'.',
    unclear?'MyLoad nuk e verifikoi dot listën e plotë të PO-ve. Duhet kontroll me dorë.':
      'MyLoad gjeti dallime mes BOL-it të dorëzuar dhe rate con-it.'
  ];
  if(expected.length)lines.push('PO të përputhura me rate con-in: '+matched+' nga '+expected.length+'.');
  if(missing.length)lines.push((unclear?'PO që duhen verifikuar':'PO që nuk u gjetën në BOL')+' ('+missing.length+')\n'+missing.join('\n'));
  if(extra.length)lines.push('PO të tjera në BOL për kontroll ('+extra.length+')\n'+extra.join('\n'));
  if(unclear&&!missing.length&&expected.length)lines.push('PO për krahasim me origjinalin\n'+expected.join('\n'));
  lines.push('Krahasoji me rate con-in dhe pyete shipperin a janë ngarkuar krejt porositë. Nëse mungon një faqe ose nuk lexohet, skanoje përsëri në MyLoad. Lajmëro Nartën dhe mos u nis pa e sqaruar.',
    'Narta Express LLC');
  const content=lines.join('\n\n');
  if(content.length>48000)throw Error('po_alert_too_long');
  const title=unclear?'Kontrollo PO-të me dorë':missing.length===1?'1 PO nuk u gjet në BOL':
    missing.length?missing.length+' PO nuk u gjetën në BOL':'Kontrollo dallimet në PO';
  return {message:{
    subject:'[MyLoad] Para nisjes • '+title+' | #'+job.loadNumber,
    body:{contentType:'Text',content},
    toRecipients:[{emailAddress:{address:job.recipient}}],
    ccRecipients:[{emailAddress:{address:nartaOffice}}],
    internetMessageHeaders:[{name:'X-RoadReady-PO-Alert',value:job.id}]
  }};
}

export async function handlePickupPoAlert(req,deps){
  if(req.method!=='POST')return reply(405);
  const ticket=await readTicket(req).catch(()=>null);
  if(!ticket)return reply(400);
  const call=(name,args)=>rpc(name,args,deps);
  let job;
  try{job=await call('rr_pickup_po_alert_claim',{p_ticket:ticket});}
  catch{return reply(503);}
  if(!job)return reply(403);
  if(!validId(job.id))return reply(503);

  // Resolve both recipients from the claim. There is no broker thread or
  // attachment. One provider submission covers the driver and the office.
  let status='failed',providerId=null,submitted=false;
  try{
    const mail=pickupPoAlertMail(job),sender=await nartaSender(call);
    submitted=true;
    const result=await submitNartaMail(mail,sender,deps.request,'rr-pickup-po-alert-'+job.id);
    if(result?.status===202&&validId(result.providerMessageId)){
      status='accepted';providerId=result.providerMessageId;
    }else if(!result||result.status>=500||[202,408,409,429].includes(result.status)){
      status='unknown';
    }
  }catch{if(submitted)status='unknown';}
  try{
    const saved=await call('rr_pickup_po_alert_finish',{
      p_id:job.id,p_status:status,p_provider_id:providerId
    });
    return reply(saved===true?204:503);
  }catch{return reply(503);}
}
