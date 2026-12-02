import {brokerEmail, stopArrivalTime} from './stopGuide.js';

const minute = 60_000;

export function detentionStage(state, now) {
  if (state.contactedAt) return {kind:'contacted'};
  const due = Date.parse(state.notifyAt);
  if (now >= due) return {kind:'due'};
  return {kind:now >= Date.parse(state.remindAt) ? 'soon' : 'waiting', minutes:Math.ceil((due - now) / minute)};
}

export function detentionEmail(load, stop, label, checkInAt) {
  const recipient = brokerEmail(load);
  if (!recipient) return null;
  const location = [stop.place, stop.address].filter(Boolean).join(', ');
  const subject = ('Detention request – load ' + load.load_number + ' – ' + label).replace(/[\r\n]+/g,' ');
  const body = `Hello,\n\nI checked in for ${label.toLowerCase()}${location ? ' at ' + location : ''} on ${stopArrivalTime(checkInAt, stop.zone)} for load ${load.load_number}. I’m still waiting. Please confirm detention approval in writing, the payable start time and the hourly rate.\n\nThank you.`;
  return {recipient,href:'mailto:' + encodeURIComponent(recipient).replace('%40','@') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)};
}

// Use the stop's calendar clock even when the phone is set to a different zone.
export function localCheckInValue(instant, zone) {
  const formatter = new Intl.DateTimeFormat('en-US', {timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({type,value})=>[type,value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function checkInZone(zone) {
  if (zone) {
    try { new Intl.DateTimeFormat('en-US',{timeZone:zone}); return zone; } catch { /* Unknown stop zone. */ }
  }
  return 'UTC';
}

export function checkInInstants(wall, zone) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(wall)) return [];
  const wallAsUtc = Date.parse(wall + ':00Z');
  if (!Number.isFinite(wallAsUtc)) return [];
  // Try both offsets on either side of a clock change. Spring gaps have no match,
  // and a repeated fall hour has two distinct answers for the driver to choose.
  const day = 1440 * minute;
  const candidates = new Set();
  for (const sample of [wallAsUtc - day, wallAsUtc, wallAsUtc + day]) {
    const offset = Date.parse(localCheckInValue(sample, zone) + ':00Z') - sample;
    const instant = new Date(wallAsUtc - offset).toISOString();
    if (localCheckInValue(instant, zone) === wall) candidates.add(instant);
  }
  return [...candidates].sort();
}
