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
  const active = loads.filter(load => {
    const report = reports[load.id];
    const observed=report?.revision === (load.updated_at || load);
    if (observed && report.finished) return false;
    if (load.status==='delivered') return observed ? report.openTerminal : openTerminals.has(load.id);
    return ['assigned','picked_up','staging'].includes(load.status);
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
    return !Number.isFinite(at) || localDay(at,load.pickup_timezone) <= localDay(now,load.pickup_timezone);
  });
  const current = started[0] || (!showNext && due) || null;
  return {current, upcoming:assigned.filter(load=>load !== current), planned};
}
