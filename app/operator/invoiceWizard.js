import {loadOriginal} from './portalData.js';
import {getCompanyScan} from './companyScanStore.js';
import {sha256} from './driverRecordUpload.js';

export function invoiceCents(input){
  const value=String(input??'').trim().replace(/^\$\s*/,'');
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value))return null;
  const [whole,part='']=value.replaceAll(',','').split('.');
  const cents=Number(whole)*100+Number(part.padEnd(2,'0'));
  return Number.isSafeInteger(cents)&&cents>0?cents:null;
}
export const decimal=cents=>cents>0?(cents/100).toFixed(2):'';
export const attachedReceipt=doc=>['supporting','expense'].includes(doc.kind)&&
  /(?:lump(er|ing)|unload(?:ing)?|capstone|(?:^|[\s_-])(?:fhi|receipt)(?=[\s_.-]|$))/i.test(doc.file_name||'')&&
  !/(?:fuel|diesel|toll|repair|parking|seal|cargo)/i.test(doc.file_name||'');
export async function importReceipt(file,load){
  if(!file?.size||!['application/pdf','image/png','image/jpeg','image/webp'].includes(file.type))throw Error('Choose a PDF, JPG, PNG or WebP receipt.');
  return {id:'local-'+crypto.randomUUID(),load_id:load.id,kind:'supporting',file_name:file.name,
    sha256:await sha256(await file.arrayBuffer()),byte_size:file.size,mime_type:file.type,
    is_current:true,is_ready:true,localFile:file};
}
export async function invoiceSource(client,doc){
  if(doc.localFile)return {file:doc.localFile,revision:0,corrected:false};
  const source=await loadOriginal(client,doc);
  const original=new File([source],doc.file_name,{type:source.type});
  if(doc.kind==='expense'||doc.invoice_supplement===true)return {file:original,revision:0,corrected:false};
  return getCompanyScan(client,doc,original);
}

export async function packetStatus(client,id){
  const {data,error}=await client.rpc('rr_company_packet_status',{p_load_id:id});
  if(error||!['none','sending','accepted','review','retry','denied'].includes(data?.status))
    throw Error('Could not check earlier sends. Refresh before sending.');
  if(data.owner===true&&['sending','review'].includes(data.status)){
    // Finalize a stored provider receipt on the existing status refresh. This
    // checks the archived claim only and never sends mail or unlocks a retry.
    try{
      const checked=await client.rpc('rr_company_packet_verify_submission',{p_load_id:id});
      if(!checked.error&&checked.data?.status==='accepted')return checked.data;
    }catch{/* Preserve the original hold if verification is unavailable. */}
  }
  return data;
}
export function canStart(status){return ['none','retry'].includes(status?.status);}
export const mailLimit=2883584;
export async function sendInvoice(client,load,draft,packet,charges){
  const {file,number,date,totalCents,sources}=packet;
  if(file.size>mailLimit||file.type!=='application/pdf')throw Error('File cannot be sent directly.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const parts=[];
  for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
  const body={loadId:load.id,revision:draft.officeBilling.revision,grossCents:load.gross_cents,
    number,date,totalCents,freightCents:charges.freightCents,receipts:charges.receipts,
    sources:sources.map(({doc,revision})=>({id:doc.id,sha256:doc.sha256,revision})),
    sha256:await sha256(bytes),pdf:btoa(parts.join('')),approved:true};
  try{
    const {data,error}=await client.functions.invoke('rr-company-packet-send',{body});
    const status=error?(await error.context?.json?.())?.status:data?.status;
    if(status==='accepted'&&!error)return 'accepted';
    if(['invalid','retry','stale','denied','unavailable','invoiced','sending'].includes(status))return status;
  }catch{}
  return 'review';
}
