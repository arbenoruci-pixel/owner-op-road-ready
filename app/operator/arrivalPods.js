import {driverSharedDocuments, loadOriginal} from './portalData.js';

const fields = 'id,load_id,kind,file_name,mime_type,byte_size,sha256,chunk_count,storage_backend,storage_path,is_ready,operator_visible';
const shareable = pod => typeof pod?.id === 'string' && pod.id && pod.original === true && pod.rejected === false;

// Use the RPC's route order and stable stop keys. A legacy load-level receipt
// has no delivery identity, and a private correction stays in office review.
export function arrivalPods(route, currentStop, recipientRole) {
  if (!Array.isArray(route) || !currentStop?.key || !['broker', 'facility'].includes(recipientRole)) return [];
  const index = route.findIndex(stop => stop.key === currentStop.key);
  if (index < 0 || route[index].kind !== currentStop.kind ||
      route.filter(stop => stop.key === currentStop.key).length !== 1) return [];
  const current = route[index];
  if (current.kind !== 'delivery') return [];
  const owners = new Map();
  for (const stop of route) {
    for (const pod of stop.pods || []) {
      if (owners.has(pod.id) && owners.get(pod.id) !== stop.key) owners.set(pod.id, null);
      else if (!owners.has(pod.id)) owners.set(pod.id, stop.key);
    }
  }
  const seen = new Set();
  function originals(stop) {
    if (stop.kind !== 'delivery' || !stop.key) return [];
    const result = [];
    for (const pod of stop.pods || []) {
      if (!shareable(pod) || owners.get(pod.id) !== stop.key || seen.has(pod.id)) continue;
      seen.add(pod.id);
      result.push({id: pod.id, name: pod.name || 'POD', stopKey: stop.key, stopLabel: 'Delivery ' + stop.number});
    }
    return result;
  }
  const own = originals(current);
  if (own.length || recipientRole === 'facility') return own;
  // A saved, non-rejected POD counts as a completed delivery in the portal.
  return route.slice(0,index).flatMap(originals);
}

export async function loadArrivalPodFiles(client, loadId, selected) {
  if (!selected.length) return [];
  const ids = selected.map(pod => pod.id);
  const unavailable = 'The selected POD is unavailable. Reopen the arrival email to refresh its attachments.';
  if (!loadId || new Set(ids).size !== ids.length) throw Error(unavailable);
  const [{data:route,error:routeError}, {data:docs,error:docError}] = await Promise.all([
    client.rpc('rr_lease_driver_route', {p_load_id:loadId}),
    driverSharedDocuments(client, fields).eq('load_id',loadId).eq('kind','pod').in('id',ids),
  ]);
  if (routeError || docError || !Array.isArray(route) || !Array.isArray(docs)) throw Error(unavailable);
  const files = [];
  for (const {id, stopKey} of selected) {
    const matches = route.filter(stop => stop.pods?.some(pod => pod.id === id));
    const doc = docs.find(item => item.id === id && item.load_id === loadId && item.kind === 'pod' && item.operator_visible && item.is_ready);
    if (!doc || matches.length !== 1 || matches[0].kind !== 'delivery' || matches[0].key !== stopKey ||
        !matches[0].pods.some(pod => pod.id === id && shareable(pod))) throw Error(unavailable);
    const blob = await loadOriginal(client, doc);
    files.push(new File([blob], doc.file_name, {type:blob.type}));
  }
  return files;
}
