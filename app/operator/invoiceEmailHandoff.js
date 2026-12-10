import {sha256} from './driverRecordUpload.js';

// Preparing an Outlook draft or sharing files never submits the invoice or
// marks it as sent. Only verified provider draft links are opened.
// Keep the checked, immutable packet available while someone reads the email
// instructions. The visible email panel renews this check before it expires
// and checks again whenever the app returns to the foreground.
export const invoiceEmailCheckMs=120000;
export const invoiceEmailBody='Please find the invoice, rate confirmation and signed delivery documents attached.\n\nNarta Express LLC';
export const invoiceDraftLimits=Object.freeze({bytes:18*1024*1024,attachments:20});
export const invoiceDraftConnectUrl='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-outlook-sender/connect?drafts=1';

export function canShareInvoiceFile(file,nav=globalThis.navigator){
  return canShareInvoiceFiles([file],nav);
}
export function canShareInvoiceFiles(files,nav=globalThis.navigator){
  try{return Boolean(files?.length&&files.every(file=>file?.size>0)&&typeof nav?.share==='function'&&nav.canShare?.({files}));}
  catch{return false;}
}

export function selectedInvoiceAttachments(packet,selectedIds){
  const available=packet.attachments;
  if(!Array.isArray(available)||!available.length)throw Error('attachments_missing');
  const ids=selectedIds===undefined?available.map(item=>item.id):selectedIds;
  if(!Array.isArray(ids)||new Set(ids).size!==ids.length||!ids.includes('invoice')||
    ids.some(id=>!available.some(item=>item.id===id)))throw Error('attachment_selection');
  const selected=available.filter(item=>ids.includes(item.id));
  if(selected.some(item=>!item.file?.size)||selected[0]?.id!=='invoice')throw Error('attachments_missing');
  return selected;
}

export function safeInvoiceDraftLink(value){
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      !['outlook.live.com','outlook.office.com','outlook.office365.com'].includes(url.hostname))return null;
    return url.href;
  }catch{return null;}
}

export async function invoiceDraftRequest(load,draft,packet,charges,selectedIds){
  const chosen=selectedInvoiceAttachments(packet,selectedIds);
  if(chosen.length>invoiceDraftLimits.attachments||chosen.reduce((sum,item)=>sum+item.file.size,0)>invoiceDraftLimits.bytes)
    throw Error('attachments_too_large');
  const attachments=[];
  for(const item of chosen){
    const bytes=new Uint8Array(await item.file.arrayBuffer()),digest=await sha256(bytes);
    if(item.sha256&&item.sha256!==digest)throw Error('attachments_changed');
    const chunks=[];
    for(let i=0;i<bytes.length;i+=16384)chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
    attachments.push({id:item.id,kind:item.kind,name:item.file.name,type:item.file.type,
      sha256:digest,base64:btoa(chunks.join(''))});
  }
  return {loadId:load.id,revision:draft.officeBilling.revision,grossCents:load.gross_cents,
    number:packet.number,date:packet.date,totalCents:packet.totalCents,freightCents:charges.freightCents,
    receipts:charges.receipts,sources:packet.sources.map(({doc,revision})=>({id:doc.id,sha256:doc.sha256,revision})),
    attachments,approved:true};
}

export async function createInvoiceEmailDraft(client,load,draft,packet,charges,selectedIds){
  const body=await invoiceDraftRequest(load,draft,packet,charges,selectedIds);
  let response;
  try{
    const {data,error}=await client.functions.invoke('rr-company-invoice-draft',{body});
    response=error?(await error.context?.json?.()):data;
  }catch{return {status:'review'};}
  if(response?.status==='ready'){
    const webLink=safeInvoiceDraftLink(response.webLink);
    if(!webLink||response.attachmentCount!==body.attachments.length)return {status:'review'};
    return {status:'ready',webLink,attachmentCount:response.attachmentCount};
  }
  if(response?.status==='needs_connection')return {status:'needs_connection',connectUrl:invoiceDraftConnectUrl};
  if(['preparing','review','stale','invoiced','too_large','denied','unavailable','invalid','retry'].includes(response?.status))
    return {status:response.status};
  return {status:'review'};
}

// A definitive rejected submission can be recovered as an unsent draft using
// the same reviewed files. Unknown send outcomes must first be reconciled.
export async function recoverFailedInvoiceEmail(client,sendStatus,load,draft,packet,charges,selectedIds){
  if(sendStatus!=='retry')return null;
  try{return await createInvoiceEmailDraft(client,load,draft,packet,charges,selectedIds);}
  catch(error){return {status:error.message==='attachments_too_large'?'too_large':
    error.message==='attachments_changed'?'stale':'unavailable'};}
}

export function invoiceEmailCheckValid(checkedUntil,now=Date.now()){
  return Number.isFinite(checkedUntil)&&checkedUntil>=now&&checkedUntil-now<=invoiceEmailCheckMs;
}

// Call directly from the final tap, after a separate current-document check.
// There is deliberately no async preparation before navigator.share().
export function openInvoiceEmail(packet,{checkedUntil,now=Date.now(),nav=globalThis.navigator,selectedIds}={}){
  if(!invoiceEmailCheckValid(checkedUntil,now))throw Error('review_expired');
  const chosen=packet.attachments?selectedInvoiceAttachments(packet,selectedIds):null;
  const files=chosen?chosen.map(item=>item.file):[packet.file];
  if(!canShareInvoiceFiles(files,nav))throw Error('file_share_unavailable');
  const text=chosen?'Please find the following files attached:\n'+chosen.map(item=>item.label).join('\n')+'\n\nNarta Express LLC':invoiceEmailBody;
  return nav.share({files,title:packet.subject,text});
}
