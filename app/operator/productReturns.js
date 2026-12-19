import {requestWithDeadline} from './operatorRequestDeadline.js';

export async function returnRpc(client,name,args){
  const {data,error}=await requestWithDeadline(signal=>{
    const query=(client.networkClient||client).rpc(name,args);
    return query.abortSignal?.(signal)??query;
  },{timeoutMs:15000});
  if(error||data==null)throw Error('Could not confirm the return. Check your connection.');
  return data;
}

export function mailLabel(row){
  if(row.resolved_at)return 'Return resolved';
  if(row.state==='submitted')return 'Broker email submitted';
  if(row.state==='review')return 'Broker email unconfirmed. Contact dispatch now.';
  return 'Broker email pending';
}

// Do not clear a hold until every selected original is confirmed on the server.
// The server validates same-load ownership, ready bytes and the recorded document category.
export async function resolveReturnWithEvidence({client,id,note,documents,reviewed}){
  if(!reviewed||!note?.trim()||!documents?.length||documents.length>8||new Set(documents).size!==documents.length)
    throw Error('Review the return receipt and confirm the resolution first.');
  const result=await returnRpc(client,'rr_resolve_product_return_with_evidence',{
    p_id:id,p_resolution:note.trim(),p_documents:documents,
  });
  if(result!==true)throw Error('Resolution unconfirmed. Refresh and check the existing return before retrying.');
  return true;
}

export function returnInvoiceLabel(row){
  if(row.resolved_at)return 'Return resolved';
  if(row.invoice_state==='invoiced')return 'Already invoiced · Review the return with dispatch';
  if(row.invoice_state==='processing')return 'Invoice in progress or under review · Check with dispatch';
  if(row.invoice_state==='return')return 'Invoice on hold';
  return 'Invoice status unconfirmed · Check with dispatch';
}

// Keep a durable, increasing set of photo IDs. If the urgent notice has
// already been claimed, the server keeps new originals for office review.
export async function linkReturnPhotos({client,loadId,row,files,upload,onProgress}){
  const ids=new Set(row.photos||[]),late=new Set(row.late_photos||[]);
  let linked=ids.size;
  const progressive=Number.isInteger(row.expected)&&Array.isArray(row.late_photos);
  const save=async()=>{
    if(!ids.size)return;
    try{
      if(await returnRpc(client,'rr_product_return_photos',{p_id:row.id,p_documents:[...ids]})===true){
        linked=ids.size;
        onProgress?.(linked);
      }
    }catch{/* The next checkpoint includes any IDs the last response missed. */}
  };
  for(const file of files){
    try{for(const id of await upload(client,loadId,'return_photo',file))if(!late.has(id))ids.add(id);}
    catch{/* Keep the urgent report and continue saving the remaining photos. */}
    if(progressive&&ids.size>linked)await save();
  }
  if(!progressive||ids.size>linked)await save();
  const expected=row.expected??files.length;
  return {row,missing:Math.max(0,expected-linked)};
}

export async function reportReturn({client,loadId,stopKey,note,files,requestId,upload,onHold,onProgress}){
  const row=await returnRpc(client,'rr_report_product_return',{
    p_load_id:loadId,p_stop_key:stopKey||null,p_note:note.trim(),p_expected:files.length,p_request_id:requestId
  });
  if(!row.id||row.resolved_at)throw Error('Check the previous report.');
  onHold(row);
  if(!row.own_request||!files.length)return {row,missing:row.own_request?0:files.length};
  return linkReturnPhotos({client,loadId,row,files,upload,onProgress});
}
