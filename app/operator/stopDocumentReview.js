import {arrivalPods} from './arrivalPods.js';
import {loadOriginal} from './portalData.js';

const receiptStates = new Set(['ready','accepted','review','preparing','sending','retry','unavailable','attachment_limit']);

export function stopMailFiles(route,stop) {
  if (stop.kind === 'pickup') {
    return (stop.bolFiles || []).filter(file => file.id && file.original !== false)
      .map(file => ({id:file.id,name:file.name || file.file_name || 'Pickup BOL',stopKey:stop.key}));
  }
  // A completion email belongs to this delivery; a previous delivery's original cannot be substituted.
  return arrivalPods(route,stop,'facility');
}

export async function reviewMailRequest({client,loadId,stop,recipient,files,statusOnly,allowOfficeHold=false}) {
  if (!recipient || !files.length || files.some(file => !file.id || file.stopKey !== stop.key)) return 'stale';
  const pickup = stop.kind === 'pickup';
  const params = {p_load_id:loadId,p_stop_key:stop.key,p_document_id:files[0].id};
  if (pickup && files.length !== 1) return 'stale';
  try {
    const response = pickup && statusOnly
      ? await client.rpc('rr_driver_bol_mail_status', params)
      : await client.functions.invoke(pickup ? 'rr-broker-bol' : 'rr-arrival-pod-mail', {
          body:pickup ? {loadId,stopKey:stop.key,recipient,documentId:files[0].id}
            : {loadId,stopKey:stop.key,recipient,documentIds:files.map(file => file.id),purpose:'delivery_review',statusOnly},
          timeout:45000,
        });
    if (response.error) {
      const code = response.error.context?.status;
      if ([400,401,403,409].includes(code)) return 'stale';
      if (code === 413) return 'attachment_limit';
      return 'unknown';
    }
    const result = response.data;
    if (result?.recipient?.toLowerCase() !== recipient.toLowerCase() || !receiptStates.has(result?.status)) return 'stale';
    // A transport review can also mean an uncertain provider response. Only
    // a verified, unsent office hold may release a driver's explicit Finish.
    if(allowOfficeHold && stop.kind==='delivery' && stop.terminalRules?.sendDocument===false &&
       stop.terminalRules?.awaitBrokerOk===false && ['review','retry'].includes(result.status)){
      const proof=await client.rpc('rr_driver_delivery_mail_held',{
        p_load_id:loadId,p_stop_key:stop.key,p_recipient:recipient,p_document_ids:files.map(file=>file.id)
      });
      if(proof.error || typeof proof.data!=='boolean')return 'unknown';
      if(proof.data)return 'office_hold';
    }
    return result.status;
  } catch {
    return 'unknown';
  }
}

export async function loadStopBolFiles(client,loadId,selected) {
  if (selected.length !== 1) throw Error('Select one pickup original.');
  const [{id,stopKey}] = selected;
  const {data,error} = await client.rpc('rr_pickup_bol_list',{p_load_id:loadId,p_stop_key:stopKey});
  const source = !error && Array.isArray(data) && data.find(file=>file.id===id && file.load_id===loadId && file.kind==='bol');
  if (!source) throw Error('This pickup BOL is unavailable.');
  const blob=await loadOriginal(client,source);
  return [new File([blob],source.file_name,{type:blob.type})];
}
