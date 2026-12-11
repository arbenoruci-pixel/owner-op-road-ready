import {driverSharedDocuments,loadOriginal} from './portalData.js';

const originalFields = 'id,load_id,kind,file_name,mime_type,storage_backend,storage_path,byte_size,sha256,chunk_count,is_ready';

export async function loadCompletedOriginal(client, loadId, file, driverPreview) {
  if (!loadId || !file?.id || !file.original || !['pod','bol'].includes(file.kind)) throw Error('Original unavailable.');
  if(client?.operatorLocalFirst&&!driverPreview&&file.localDocument?.load_id===loadId&&file.localDocument.id===file.id){
    return {name:file.localDocument.file_name,blob:await loadOriginal(client,file.localDocument)};
  }
  if (file.kind==='bol' && file.stopKey) {
    // A corrected BOL may have been filed originally as supporting evidence.
    // Recheck its effective role and exact stop without changing that original.
    const {data,error}=await client.rpc('rr_pickup_attachments',{p_load_id:loadId,p_stop_key:file.stopKey});
    const source=!error && Array.isArray(data) && data.find(row=>row.id===file.id && row.load_id===loadId &&
      row.kind==='bol' && row.attachment_kind==='bol' && row.is_ready && (!driverPreview || row.operator_visible));
    if (!source) throw Error('Original unavailable.');
    return {name:source.file_name,blob:await loadOriginal(client,source)};
  }
  const query = driverPreview
    ? driverSharedDocuments(client,originalFields)
    : client.from('rr_lease_documents').select(originalFields).eq('is_ready',true);
  const {data,error} = await query.eq('id',file.id).eq('load_id',loadId).eq('kind',file.kind).maybeSingle();
  if (error || !data) throw Error('Original unavailable.');
  return {name:data.file_name,blob:await loadOriginal(client,data)};
}

// A stop-specific filing is authoritative. Older load-level documents can be
// assigned only when there is a single stop of that kind on the route.
export function completedStopFiles(load, stops, stop, documents, podReviews = []) {
  const pickup = stop.kind === 'pickup';
  const kind = pickup ? 'bol' : 'pod';
  const explicit = (pickup ? stop.bolFiles : stop.pods) || [];
  const matches = new Map();
  for (const item of explicit) {
    if (item.id) matches.set(item.id, {...item, kind});
  }
  const single = stops.filter(item => item.kind === stop.kind).length === 1;
  const originals = (documents || []).filter(doc => doc.load_id === load.id && doc.kind === kind && doc.is_ready);
  if (single) {
    // These are receipts from the same load; never use an operator's review on another load.
    const legacy = pickup
      ? (Array.isArray(stop.bolFiles) ? [] : originals.map(doc => ({id:doc.id})))
      : podReviews.filter(review => review.load_id === load.id && review.document_id)
        .map(review => ({id:review.document_id,rejected:review.review_status === 'REJECTED'}));
    if (!pickup && load.final_pod_id) legacy.push({id:load.final_pod_id});
    for (const item of legacy) {
      if (!matches.has(item.id)&&![...matches.values()].some(file=>file.serverId===item.id)) {
        matches.set(item.id,{...item, kind, original:originals.some(doc => doc.id === item.id)});
      }
    }
  }
  return [...matches.values()].map(file => {
    const doc = originals.find(row => row.id === file.id||row.id===file.serverId);
    return {...file,...(pickup && stop.key ? {stopKey:stop.key} : {}),name:file.name || doc?.file_name || kind.toUpperCase()};
  });
}

function hasTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function completedStopEvents(stop, files, receipts) {
  const events = [];
  function add(label, at, detail) {
    if (hasTime(at)) events.push({label, at, detail});
  }
  const progress = stop.terminalProgress || {};
  add('Arrived',stop.arrivedAt);
  add('Checked in',progress.checkedInAt);
  add(stop.kind === 'pickup' ? 'Loaded' : 'Unloaded',progress.handledAt);
  for (const file of files) {
    add(file.kind.toUpperCase() + ' saved', file.attachedAt, file.name);
    if ([file.id,file.serverId].includes(progress.manuallySentDocumentId)&&progress.manuallySentDocumentId) {
      add(file.kind.toUpperCase() + ' email marked sent by driver',progress.manuallySentAt,file.name);
    }
    for (const receipt of receipts || []) {
      if (receipt.status === 'accepted' && receipt.stopKey === stop.key &&
          receipt.kind === file.kind && [file.id,file.serverId].includes(receipt.documentId)) {
        add(file.kind.toUpperCase() + ' submitted to broker',receipt.at,file.name);
      }
    }
  }
  add('Broker OK confirmed',progress.brokerOkAt);
  add(stop.kind === 'pickup' ? 'Pickup completed' : 'Delivery completed', stop.doneAt);
  return events.sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
}
