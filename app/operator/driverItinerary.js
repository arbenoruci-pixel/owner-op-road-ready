import {pickupWindowDay} from './appointmentWindow.js';

// Pickup days follow the appointment's local timezone, including overnight moves.
function localDay(timestamp, zone) {
  try {
    return new Intl.DateTimeFormat('en-CA', {timeZone:zone || 'America/Chicago',
      year:'numeric', month:'2-digit', day:'2-digit'}).format(timestamp);
  } catch {
    return new Date(timestamp).toISOString().slice(0,10);
  }
}

function appointmentTime(load) {
  const value = Date.parse(load.pickup_at);
  return Number.isFinite(value) ? value : Infinity;
}

export function stopActivity(stops) {
  let latest = null;
  for (const stop of stops || []) {
    for (const value of [stop.arrivedAt, stop.doneAt, ...Object.values(stop.terminalProgress || {})]) {
      if (typeof value !== 'string') continue;
      const timestamp = Date.parse(value);
      if (Number.isFinite(timestamp) && (latest === null || timestamp > latest)) latest = timestamp;
    }
  }
  return latest;
}

export function driverItinerary(loads, reports, {showNext=false, now=Date.now(), openTerminals=new Set()} = {}) {
  // Keep the card mounted so its route can settle. A receipt on a multi-drop
  // trip never proves that the last stop is finished.
  const review = [];
  const active = loads.filter(load => {
    if (load.cancelled_at) return false;
    const report = reports[load.id];
    const observed=report?.revision === (load.updated_at || load);
    if (observed && report.finished) return false;
    if (load.status==='delivered') return observed ? report.openTerminal : openTerminals.has(load.id);
    if (!['assigned','picked_up','staging'].includes(load.status)) return false;
    if (load.status!=='staging' && !openTerminals.has(load.id) &&
        ((!observed && (load.actual_delivery_date || load.final_pod_id || load.pod_received_at)) ||
         (load.status==='assigned' && (!observed || report.activity==null) &&
          !Number.isFinite(appointmentTime(load)) && !pickupWindowDay(load)))) {
      review.push(load);
      return false;
    }
    return true;
  });
  const byPickup = (a,b) => appointmentTime(a) - appointmentTime(b) || String(a.id).localeCompare(String(b.id));
  const assigned = active.filter(load => load.status !== 'staging').sort(byPickup);
  const planned = active.filter(load => load.status === 'staging').sort(byPickup);
  const activity = load => {
    const report = reports[load.id];
    return report?.revision === (load.updated_at || load) ? report.activity : null;
  };
  const started = assigned.filter(load => load.status === 'picked_up' || load.status === 'delivered' || activity(load) != null);
  started.sort((a,b) => (activity(b) ?? -Infinity) - (activity(a) ?? -Infinity) || byPickup(a,b));
  const due = assigned.find(load => {
    const at = appointmentTime(load);
    const day = Number.isFinite(at) ? localDay(at,load.pickup_timezone) : pickupWindowDay(load);
    return Boolean(day) && day <= localDay(now,load.pickup_timezone);
  });
  const current = started[0] || (!showNext && due) || null;
  return {current, upcoming:assigned.filter(load=>load !== current), planned, review};
}
