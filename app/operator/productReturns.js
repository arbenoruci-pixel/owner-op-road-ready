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

// Confirm the server-side hold before the first (potentially slow) image upload.
export async function reportReturn({client,loadId,stopKey,note,files,requestId,upload,onHold}){
  const row=await returnRpc(client,'rr_report_product_return',{
    p_load_id:loadId,p_stop_key:stopKey||null,p_note:note.trim(),p_expected:files.length,p_request_id:requestId
  });
  if(!row.id||row.resolved_at)throw Error('Check the previous report.');
  onHold(row);
  if(!row.own_request||!files.length)return {row,missing:row.own_request?0:files.length};
  const ids=new Set();
  for(const file of files){
    try{for(const id of await upload(client,loadId,'return_photo',file))ids.add(id);}
    catch{/* Continue with other photos. The report is already on file. */}
  }
  let linked=false;
  try{linked=await returnRpc(client,'rr_product_return_photos',{p_id:row.id,p_documents:[...ids]});}
  catch{/* A deadline in the outbox releases the message even without the photos. */}
  return {row,missing:files.length-(linked?ids.size:0)};
}
