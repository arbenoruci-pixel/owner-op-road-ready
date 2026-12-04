import {stopStillOpen} from './stopGuide.js';

// A delivery receipt can finish the driving work while paperwork or a pickup
// checkmark still needs attention. Keep this projection separate from billing.
export function driverLoadProgress(load, stops, {received = false, rejected = false} = {}) {
  const issues = [];
  const issueStopKeys = new Set();
  const result = {finished:false, finishedAt:null, issues, issueStopKeys};
  if (load.load_type !== 'FREIGHT' || !stops?.length || ['staging','cancelled'].includes(load.status)) return result;

  const pickups = stops.filter(stop => stop.kind === 'pickup');
  const deliveries = stops.filter(stop => stop.kind === 'delivery');
  if (!deliveries.length) return result;
  // Older uploads have no stop key. They identify a specific delivery only on
  // a single-drop load, even if the receipt timestamp exists on a multi-drop.
  const singlePod = deliveries.length === 1 && Boolean(load.pod_received_at || load.final_pod_id || received);
  const trailingStops = stops.slice(stops.lastIndexOf(deliveries.at(-1)) + 1);
  result.finished = deliveries.every(stop => stop.doneAt || (!stop.terminalWorkflow && (stop.pods?.length || singlePod)))
    && stops.every(stop => !stop.terminalWorkflow || stop.doneAt)
    && trailingStops.every(stop => !stopStillOpen(stop, stops, load.status));

  function issue(stop, message) {
    issues.push(message);
    issueStopKeys.add(stop.key);
  }
  for (const stop of pickups) {
    if (['assigned','picked_up'].includes(load.status) && stopStillOpen(stop, stops, load.status)) {
      const label = pickups.length === 1 ? 'Pickup' : 'Pickup ' + stop.number;
      issue(stop, label + ' completion missing');
    }
  }
  const finishedTimes = [];
  for (const stop of [...deliveries, ...trailingStops]) {
    const times = stop.terminalWorkflow ? [stop.doneAt] : [stop.doneAt, ...(stop.pods || []).map(pod => pod.attachedAt)];
    if (!stop.terminalWorkflow && singlePod && stop.kind === 'delivery') times.push(load.pod_received_at);
    const knownTimes = times.map(Date.parse).filter(Number.isFinite);
    // Later corrections and backfilled pickup checkmarks do not move the load
    // into a different delivery week.
    if (knownTimes.length) finishedTimes.push(Math.min(...knownTimes));
    if (stop.kind !== 'delivery') continue;
    const prefix = deliveries.length === 1 ? '' : 'Delivery ' + stop.number + ': ';
    if (stop.pods?.length) {
      if (stop.pods.every(pod => pod.rejected)) issue(stop, prefix + 'POD correction needed');
    } else if (rejected && deliveries.length === 1) {
      issue(stop, 'POD correction needed');
    } else if (!singlePod && load.billing_channel === 'FIRSTLINE_FACTORED') {
      issue(stop, prefix + 'POD missing');
    }
  }
  if (result.finished && finishedTimes.length) result.finishedAt = Math.max(...finishedTimes);
  return result;
}
