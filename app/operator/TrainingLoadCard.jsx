'use client';

import {useState} from 'react';
import {appointment} from './portalData.js';
import {stopStillOpen} from './stopGuide.js';
import {useArrivalSnapshot} from './PendingStopArrivals.jsx';
import {DetentionSummaryTarget} from './DetentionReminder.jsx';
import css from './trainingLoadCard.module.css';

// Pilot only. The facility labels and staging instruction belong to this rehearsal.
export const trainingCardLoadId = 'f95459d3-3526-5585-966b-75ee8d82301d';

function locality(address) {
  return address?.match(/,\s*([^,]+),\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\s*$/)?.slice(1).join(', ');
}

function when(value, zone) {
  const formatted = appointment(value, zone);
  if (!formatted) return 'Appointment pending';
  try {
    const date = new Date(value);
    const day = date.toLocaleDateString('en-US', {timeZone: zone || 'UTC', weekday: 'short', month: 'short', day: 'numeric'});
    const time = date.toLocaleTimeString('en-US', {timeZone: zone || 'UTC', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'});
    return day + ' · ' + time;
  } catch {
    return formatted;
  }
}

function StopIcon({kind}) {
  return <svg className={css.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'pickup' ? <><path d="m3 7 9-4 9 4-9 4-9-4Z"/><path d="M3 7v10l9 4 9-4V7M12 11v10M7.5 5l9 4"/></> : kind === 'maps' ? <path d="m21 3-7 18-3.5-7.5L3 10 21 3Z"/> : kind === 'copy' ? <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></> : kind === 'done' ? <path d="m5 12 4 4L19 6"/> : <><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></>}
  </svg>;
}

function CopyReference({reference, label}) {
  const [message,setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(String(reference));
      setMessage('Copied');
    } catch {
      setMessage('Select the number to copy');
    }
  }
  return <div className={css.reference}>
    <div><small>{label} number</small><strong>{reference}</strong></div>
    <button type="button" className={css.copy} onClick={copy} aria-label={'Copy ' + label.toLowerCase() + ' reference'}><StopIcon kind="copy"/> Copy</button>
    {message && <small className={css.copyStatus} role="status">{message}</small>}
  </div>;
}

function TrainingStop({label, kind, place, address, at, zone, schedule, reference, note, guided, focused, current, position, total, progress, children}) {
  const city = locality(address);
  const split = city ? address.lastIndexOf(', ' + city) : -1;
  return <li className={css.stop} value={position} data-current={current || undefined} data-progress={progress}>
    <details className={css.stopDetails} open={focused || undefined}>
      <summary className={css.stopSummary}>
        <span className={css.stopIcon}><StopIcon kind={progress === 'Complete' ? 'done' : kind}/></span>
        <span className={css.stopHeading}>
          <span className={css.stopLabel}>{label}<span className={css.phase}>Stop {position} of {total} · {progress}</span></span>
          <strong className={css.stopLocation}>{place || city || address || 'Address pending'}</strong>
          <time dateTime={at || undefined}>{schedule || when(at, zone)}</time>
        </span>
        <span className={css.chevron} aria-hidden="true"/>
      </summary>
      <div className={css.stopBody}>
        <div className={css.placeRow}>
          <div className={css.place}>
            <div className={css.address}>{split > 0 ? <>{address.slice(0, split)}<br/>{address.slice(split + 2)}</> : address || 'Address pending'}</div>
          </div>
          {address && <a className={css.maps} aria-label={'Open ' + label.toLowerCase() + ' in Google Maps'} href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(address)} target="_blank" rel="noreferrer"><StopIcon kind="maps"/> Open Maps</a>}
        </div>
        {reference ? <CopyReference reference={reference} label={label}/> : <small className={css.noReference}>{label} reference not provided</small>}
        {note && !guided && <p className={css.note}>{note}</p>}
        {children}
      </div>
    </details>
  </li>;
}

export default function LoadCard({load, route, routeError, stopControls, arrivalActive, status, podStatus, controls, initialOpen, gross, children}) {
  const [detentionSummary,setDetentionSummary] = useState(null);
  const {queue, entries} = useArrivalSnapshot();
  const rehearsal = load.id === trainingCardLoadId && load.status === 'assigned';
  const stops = route?.length ? route : stopControls && !routeError ? [] : [
    {kind:'pickup', number:1, address:load.pickup_address, at:load.pickup_at, zone:load.pickup_timezone, reference:load.pickup_number},
    {kind:'delivery', number:1, address:load.delivery_address, at:load.delivery_at, zone:load.delivery_timezone, reference:load.delivery_number},
  ];
  const pickups = stops.filter(s => s.kind === 'pickup').length;
  const deliveries = stops.length - pickups;
  const active = load.load_type !== 'TONU' && ['assigned','picked_up','staging'].includes(load.status);
  function reportedAt(stop) {
    if (stop.arrivedAt || !stop.key || !queue) return stop.arrivedAt;
    const entry = entries[queue.lookup(load.id, stop.key)];
    if (entry?.state !== 'review' && !stop.arrivalNeedsReview) return entry?.arrivedAt || entry?.reportedAt;
  }
  const openStops = active ? stops.filter(stop => stopStillOpen(stop, stops, load.status)) : [];
  const expected = openStops[0];
  // A previous stop can still be open when the driver checks in at the next one.
  let atStop = null;
  let latestArrival = -Infinity;
  for (const stop of openStops) {
    const time = Date.parse(reportedAt(stop));
    if (time >= latestArrival) {
      latestArrival = time;
      atStop = stop;
    }
  }
  const correction = stops.find(stop => stop.pods?.some(p => p.rejected) && !stop.pods?.some(p => !p.rejected));
  const focus = atStop || expected || correction || (!active && load.load_type !== 'TONU' ? stops.at(-1) : null);
  // Keep the actionable stop above the earlier stops on a long route. Its
  // original route number and stable key still identify every action and POD.
  const first = active && focus ? focus : null;
  const displayed = first ? [first, ...stops.filter(stop => stop !== first)] : stops;
  function endpoint(stop, fallback) {
    return locality(stop?.address) || stop?.place || locality(fallback) || stop?.address || fallback;
  }
  const routeTitle = [endpoint(stops[0], load.pickup_address), endpoint(stops.at(-1), load.delivery_address)].filter(Boolean).join(' → ');
  const stage = focus ? (focus.pods?.some(p => p.rejected) && !focus.pods?.some(p => !p.rejected) ? 'POD correction' : !active ? status :
    focus.doneAt || focus.pods?.some(p => !p.rejected) ? 'Stop complete' :
    reportedAt(focus) ? 'At ' + focus.kind : 'Next: ' + focus.kind) : (active ? 'Route pending' : status);
  return <details className={css.card} open={initialOpen}>
    <summary className={css.summary}>
      <span className={css.loadLine}>
        <span className={css.id}>{load.broker_name} · {load.load_number}</span>
        <span className={css.status} data-accepted={status === 'Accepted'}>{status}</span>
      </span>
      <strong className={css.route}>{routeTitle || load.load_number}</strong>
      <span className={css.detentionSummary} ref={setDetentionSummary}/>
      {podStatus && <strong>{podStatus}</strong>}
      <span className={css.next}>{focus ? stage : 'Pickup'} <b>{focus ? focus.schedule || when(focus.at, focus.zone) : when(load.pickup_at, load.pickup_timezone)}</b></span>
    </summary>
    <div className={css.inside}>
      {(!route?.length || !arrivalActive) && (load.steps || []).filter(s => /lot|staging|check[ -]?in/i.test(s.title)).map((s,i)=><p key={i} className={css.note}><b>{s.title}</b> {s.detail}</p>)}
      {!stops.length && <p role="status">Loading route…</p>}
      <DetentionSummaryTarget.Provider value={detentionSummary}><ol className={css.timeline} role="list" aria-label="Route stops">
        {displayed.map(stop => {
          const isPickup = stop.kind === 'pickup';
          const label = isPickup ? (pickups > 1 ? 'Pickup ' + stop.number : 'Pickup') : (deliveries > 1 ? 'Delivery ' + stop.number : 'Delivery');
          const trainingPlace = isPickup ? 'Rockford Foam' : 'Owens Corning · Tallmadge Plant';
          const {key,...details} = stop;
          const openStop = stopStillOpen(stop,stops,load.status);
          const needsCorrection = stop.pods?.some(p => p.rejected) && !stop.pods?.some(p => !p.rejected);
          const focused = stop === focus || (active && openStop && Boolean(reportedAt(stop) || stop.arrivalNeedsReview)) || Boolean(needsCorrection) || !route?.length;
          const progress = needsCorrection ? 'POD correction' : stop.doneAt || (!openStop && !stop.pods?.length) ? 'Complete' :
            stop.pods?.some(p => !p.rejected) ? 'POD received' : reportedAt(stop) ? 'Arrived' : stop === expected ? 'Next stop' : 'Upcoming';
          return <TrainingStop key={key || stop.kind} {...details} label={label} current={stop === first} position={stops.indexOf(stop) + 1} total={stops.length} focused={focused} progress={progress} guided={Boolean(stop.key && (arrivalActive || stop.arrivedAt))} place={stop.place || (rehearsal ? trainingPlace : null)}>
            {rehearsal && !isPickup && <p className={css.note}>Check in at <b>Lot 2</b>. Wait for release before going to the plant.</p>}
            {stop.key && stopControls?.(stop,label)}
          </TrainingStop>;
        })}
      </ol></DetentionSummaryTarget.Provider>
      {routeError && <p role="alert">Could not load the full route. Refresh to try again.</p>}
      <div className={css.controls}>{controls}</div>
      <details className={css.more}><summary>Load Details</summary><div className={css.detailContent}>
      <div className={css.gross}><span>Load gross</span><b>{gross}</b></div>
      {children}</div></details>
    </div>
  </details>;
}
