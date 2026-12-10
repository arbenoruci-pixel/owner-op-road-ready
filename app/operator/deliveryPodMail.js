import {brokerEmail} from './stopGuide.js';
import {reviewMailRequest,stopMailFiles} from './stopDocumentReview.js';

// This is only for the signed original at the driver's active delivery.
// Office corrections, unassigned paperwork and pickup photos have other flows.
export function deliveryRecipient(load,stop){
  if(!load?.id || load.load_type!=='FREIGHT' || !['assigned','picked_up','delivered'].includes(load.status) ||
    !stop?.key || stop.kind!=='delivery' || !stop.arrivedAt || stop.arrivalNeedsReview || stop.doneAt)return '';
  return brokerEmail(load);
}

async function acceptedIds(client,loadId,stop){
  const {data,error}=await client.rpc('rr_driver_stop_mail_receipts',{p_load_id:loadId});
  if(error||!Array.isArray(data))throw Error('Receipt check unavailable');
  return new Set([stop.terminalProgress?.manuallySentDocumentId,...data.filter(r=>r.stopKey===stop.key &&
    r.status==='accepted'&&r.kind==='pod').map(r=>r.documentId)]);
}

// Only a deliberate final upload calls this function. No effect on mount,
// completion, Add more, or refresh may submit an email.
export async function emailUploadedPod(client,load,stop,result,recipient){
  if(!recipient||recipient!==deliveryRecipient(load,stop)||result?.loadId!==load.id||
    !result.documentId||result.stopKey!==stop.key||result.orphan||result.review_status!=='PENDING'||
    stop.pods?.some(p=>p.id===result.documentId))return 'manual';
  try{
    const sent=await acceptedIds(client,load.id,stop);
    if(sent.has(result.documentId))return 'already';
    const args={client,loadId:load.id,stop,recipient,files:[{id:result.documentId,stopKey:stop.key}]};
    const status=await reviewMailRequest({...args,statusOnly:true});
    if(status!=='ready')return status;
    return await reviewMailRequest({...args,statusOnly:false});
  }catch{return 'unknown';}
}

export function podEmailMessage(status){
  if(status==='accepted')return 'POD submitted to Outlook. Broker receipt is unconfirmed.';
  if(status==='already')return 'A previous POD submission is on file. Check broker receipt.';
  if(['review','unknown','sending','preparing'].includes(status))return 'Check broker email status before resending';
  if(status==='manual')return 'No new email sent. Review the saved POD';
  if(status==='missing')return 'No broker email assigned. Contact dispatch';
  return 'Broker email not sent. Open Email POD to broker';
}

// Previously filed documents may still need a manual review. Never silently
// mail these when the driver finishes a stop or opens a historical load.
export async function pendingDeliveryFiles(client,load,route,stop){
  const files=stopMailFiles(route,stop);
  if(!files.length||stop.kind!=='delivery'||!brokerEmail(load))return [];
  const sent=await acceptedIds(client,load.id,stop);
  return files.filter(f=>!sent.has(f.id));
}
