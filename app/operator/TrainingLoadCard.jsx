'use client';

import {useEffect, useRef, useState} from 'react';
import {appointment} from './portalData.js';
import {pickupCompleteForTransit} from './driverLoadProgress.js';
import {stopStillOpen,driverStopFocus,stopArrivalTime} from './stopGuide.js';
import {stopPresentation} from './stopPresentation.js';
import {useArrivalSnapshot} from './PendingStopArrivals.jsx';
import LoadTripMetrics,{useLoadOverview} from './LoadTripMetrics.jsx';
import {Schedule,LoadMemo,RemainingStops} from './LoadOverview.jsx';
import CompletedLoadDetail from './CompletedLoadDetail.jsx';
import {detentionFromUrl} from './loadAlerts.js';
import {DetentionSummaryTarget} from './DetentionReminder.jsx';
import css from './trainingLoadCard.module.css';

// Pilot only. The facility labels and staging instruction belong to this rehearsal.
export const trainingCardLoadId = 'f95459d3-3526-5585-966b-75ee8d82301d';

function locality(address) {
  return address?.trim().match(/(?:^|[,\n])\s*([^,\n]+?),\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:,\s*(?:US|USA|United States))?$/)?.slice(1).join(', ');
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

function CopyButton({value,label,children}) {
  const [result,setResult] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('Copied');
    } catch {
      setResult('Select the text to copy');
    }
  }
  return <button type="button" className={children ? css.refButton : css.copy} onClick={copy} aria-label={'Copy ' + label}>
    {children}<StopIcon kind="copy"/><span aria-live="polite">{result || (!children && 'Copy')}</span>
  </button>;
}

function References({rows,label}) {
  if (!rows.length) return null;
  function number(row) {
    const primary = row.label.split(' ')[0].toLowerCase() === label.split(' ')[0].toLowerCase();
    const copyLabel = label.toLowerCase() + ' ' + (primary ? 'number' : row.label.toLowerCase());
    if (rows.length > 1) return <CopyButton key={row.label + ':' + row.value} value={row.value} label={copyLabel}>
      <small>{row.label}</small><strong>{row.value}</strong>
    </CopyButton>;
    return <div className={css.reference} key={row.label + ':' + row.value}>
      <div><small>{row.label}</small><strong>{row.value}</strong></div>
      <CopyButton value={row.value} label={copyLabel}/>
    </div>;
  }
  return <div className={css.numbers} data-multiple={rows.length > 1 || undefined}>
    {rows.slice(0,2).map(number)}
    {rows.filter(row=>row.label==='Pickup number').length>1 &&
      <CopyButton value={rows.filter(row=>row.label==='Pickup number').map(row=>row.value).join('\n')} label="all pickup numbers">
        <strong>Copy all pickup numbers</strong>
      </CopyButton>}
    {rows.length > 2 && <details className={css.moreNumbers}><summary>{rows.length - 2} more {rows.length === 3 ? 'reference' : 'references'}</summary>
      {rows.slice(2).map(number)}
    </details>}
  </div>;
}

function TrainingStop({label, routeKey, memo, plan, focused, nextPlace, count, onsite, contacts, kind, place, view, at, zone, schedule, note, guided,
  paperwork, expanded, current, position, total, progress, finished, onExpand, onCollapse, summaryRef, children}) {
  const {address,mapsHref,rawAddress,references} = view;
  const city = locality(address);
  const preview=focused && !onsite;
  const ref=references.length===1 ? references[0] : null;
  const locationDetails=<>
        <div className={css.placeRow}>
          {mapsHref ? <a className={css.maps} aria-label={'Open ' + label.toLowerCase() + ' in Google Maps: ' + address}
            href={mapsHref} target="_blank" rel="noreferrer">
            <span className={css.address}>{address}</span>
            <span className={css.mapLabel}><StopIcon kind="maps"/><span className={css.visuallyHidden}>Maps</span></span>
          </a> : <span className={css.address}>
            {rawAddress && rawAddress !== place && <span>{rawAddress}<br/></span>}
            Confirm the street address with dispatch.
          </span>}
          {address && <CopyButton value={address} label={label.toLowerCase() + ' address'}/>}
        </div>
        <References rows={references} label={label}/>
  </>;
  return <li className={css.stop} data-preview={preview||undefined} data-route-key={routeKey} value={position} data-current={current || undefined} data-focus={focused || undefined} data-finished={finished || undefined} data-progress={progress}>
    <details className={css.stopDetails} open={expanded} onToggle={event => {
      // Notification deep links can also open a stop through its native disclosure.
      if (event.currentTarget.open && !expanded) onExpand();
    }}>
      <summary ref={summaryRef} className={css.stopSummary} onClick={event => {
        event.preventDefault();
        if (expanded) onCollapse(); else onExpand();
      }}>
        {preview ? <span className={css.overviewHeading}>
          <span className={css.overviewLine}>
            <span><StopIcon kind={kind}/>{label}</span>
            <time dateTime={at||undefined}><Schedule stop={{at,zone,schedule}} fallback={when(at,zone)}/></time>
          </span>
          <strong>{place || city || locality(rawAddress) || rawAddress || 'Address pending'}</strong>
          <span className={css.visuallyHidden}>Stop {position} of {total} · {progress}</span>
        </span> : <>
        <span className={css.stopIcon}><StopIcon kind={finished ? 'done' : kind}/></span>
        <span className={css.stopHeading}>
          <span className={css.stopLabel}>{!focused && current && progress==='Arrived' ? 'At ' : ''}{label}{focused && count>1 && ' / '+count}<span className={css.phase}>Stop {position} of {total} · {progress}</span></span>
          <strong className={css.stopLocation}>{place || city || address || 'Address pending'}</strong>
          <time dateTime={at || undefined}>{schedule || when(at, zone)}</time>
          {focused && onsite && expanded && address && <span className={css.locality}>{address}</span>}
          {!expanded && city && place && <span className={css.locality}>{city}</span>}
        </span>
        <span className={css.chevron} aria-hidden="true"/>
        </>}
      </summary>
      <div className={css.stopBody}>
        {preview ? <>
          <div className={css.info}>
            <div className={css.street}>
              {address ? <><span>{address}</span><CopyButton value={address} label={label.toLowerCase()+' address'}/></> :
                <span>{rawAddress && place && rawAddress!==place && rawAddress+' · '}Confirm the street address with dispatch.</span>}
            </div>
            <div className={css.tools}>
              {ref ? <CopyButton value={ref.value} label={label.toLowerCase()+' '+(ref.label.startsWith(kind==='pickup'?'Pickup':'Delivery')?'number':ref.label.toLowerCase())}>
                <strong><span>{ref.label==='Pickup number'?'PU #':ref.label==='Delivery number'?'DEL #':ref.label}</span> {ref.value}</strong>
              </CopyButton> : <References rows={references} label={label}/>}
              {contacts}
            </div>
            {memo}
          </div>
          {plan}
          {children}
        </> : focused && onsite ? <>
          {children}
          <details className={css.stopContacts}><summary>Stop details <small>Directions &amp; calls</small></summary>
            {locationDetails}{contacts}
          </details>
        </> : <>
        {paperwork ? <details className={css.pickupLocation}><summary>Pickup address &amp; numbers</summary>{locationDetails}</details> : locationDetails}
        {children}
        {contacts}
        </>}
        {!preview && nextPlace && <span className={css.nextPlace}>Next stop <b>{nextPlace}</b></span>}
        {note && !guided && <details className={css.stopNotes}>
          <summary>{label} instructions</summary><p>{note}</p>
        </details>}
      </div>
    </details>
  </li>;
}

export default function LoadCard({pickupReceipt,load, previous, route, routeError, stopControls, arrivalActive, status, podStatus,
  controls, rateConAction, renderRatePrice, initialOpen, gross, completed=false, correction=false, completionIssues=[], issueStopKeys, brokerAction, children,
  displayMode, documents, pods, finishedAt, driverPreview=false, onOpenChange, invoiceAction, completedActions}) {
  const [detentionSummary,setDetentionSummary] = useState(null);
  const {queue, entries} = useArrivalSnapshot();
  const card = useRef(null);
  const currentHeading = useRef(null);
  const progressStrip = useRef(null);
  const otherStops = useRef(null);
  const completedHeading = useRef(null);
  const previousStage = useRef(null);
  const [chosenStop, chooseStop] = useState(null);
  const [cardDisclosure, setCardDisclosure] = useState(null);
  const rehearsal = load.id === trainingCardLoadId && load.status === 'assigned';
  const stops = route?.length ? route : stopControls && !routeError ? [] : [
    {kind:'pickup', number:1, address:load.pickup_address, at:load.pickup_at, zone:load.pickup_timezone, reference:load.pickup_number},
    {kind:'delivery', number:1, address:load.delivery_address, at:load.delivery_at, zone:load.delivery_timezone, reference:load.delivery_number},
  ];
  const pickups = stops.filter(s => s.kind === 'pickup').length;
  const deliveries = stops.length - pickups;
  const cancelled = load.load_type === 'TONU' || load.status === 'cancelled';
  const active = !completed && !cancelled && (['assigned','picked_up','staging'].includes(load.status) || (load.status==='delivered' && (displayMode==='current' || stops.some(stop=>stop.terminalWorkflow && !stop.doneAt))));
  const isCompact = completed || cancelled;
  const queued = ['featured-next','upcoming','planned','review'].includes(displayMode);
  const category = isCompact ? 'history' : queued ? 'queued' : 'active';
  const cardOpen = cardDisclosure?.category === category ? cardDisclosure.open : !isCompact && initialOpen;
  const showMileage=cardOpen && !cancelled && load.load_type==='FREIGHT';
  const overview=useLoadOverview(load,route,previous,showMileage,driverPreview || rehearsal);
  const detailsRef=useRef(null);
  function reportedAt(stop) {
    if (stop.arrivedAt || !stop.key || !queue) return stop.arrivedAt;
    const entry = entries[queue.lookup(load.id, stop.key)];
    if (entry?.state !== 'review' && !stop.arrivalNeedsReview) return entry?.arrivedAt || entry?.reportedAt;
  }
  const {expected,atStop,nextDelivery,syncing} = driverStopFocus(active ? stops : [],load.status,reportedAt,{queued,driverPreview});
  const needsCorrection = stop => stop.pods?.length ? stop.pods.every(pod => pod.rejected)
    : completed && correction && deliveries === 1 && stop.kind === 'delivery';
  const correctionStop = stops.find(needsCorrection);
  const missingPod = completed && load.billing_channel === 'FIRSTLINE_FACTORED' && !load.final_pod_id
    ? stops.find(stop => stop.kind === 'delivery' && !stop.pods?.length) : null;
  const hasIssue = stop => completed && issueStopKeys?.has(stop.key);
  const issueStop = completed && issueStopKeys ? stops.find(hasIssue) : correctionStop || missingPod;
  // Reopening paperwork must not re-time an arrival or restart detention.
  const reopened = active && !atStop && stops.find(stop=>stop.kind==='pickup' && stop.pickupReopened);
  const focus = reopened || atStop || expected || issueStop || (!active && !cancelled ? stops.at(-1) : null);
  const first = active && focus ? focus : null;
  const focused = Boolean(first && !rehearsal && !isCompact &&
    load.load_type==='FREIGHT' && status!=='Needs your review' && route?.length);
  const displayed = first ? [first, ...stops.filter(stop => stop !== first)] : stops;
  const stopKey = stop => stop.key || stop.kind + '-' + stop.number;
  const isFinished = stop => stop !== reopened && !hasIssue(stop) && !needsCorrection(stop) && (completed || (!stop.finishPending && !stopStillOpen(stop,stops,load.status)));
  const finishedStops = stops.filter(isFinished);
  const finishedCount = finishedStops.length;
  const lastFinished = finishedStops.at(-1);
  function stopLabel(stop) {
    const pickup = stop.kind === 'pickup';
    const name = pickup ? 'Pickup' : 'Delivery';
    return (pickup ? pickups : deliveries) > 1 ? name + ' ' + stop.number : name;
  }
  const currentKey = focus ? stopKey(focus) : null;
  const pickedUp = active && !queued && !reopened && status !== 'Needs your review' &&
    pickupCompleteForTransit(load, route);
  const badge = displayMode==='review' ? 'Check route' : pickedUp ? (atStop || expected?.terminalProgress?.checkedInAt ? 'At Delivery' : 'In Transit') : status;
  const accepted = status === 'Accepted';
  // A server acknowledgement must not scroll a driver away from the next stop.
  const stageCount = finishedCount + syncing.length;
  const stageKey = JSON.stringify([isCompact, currentKey, stageCount, accepted]);
  const expandedKey = chosenStop?.stage === stageKey ? chosenStop.key : currentKey;
  function selectStop(key) { chooseStop({stage:stageKey, key}); }
  function showStop(stop) {
    if(!otherStops.current)return;
    otherStops.current.open=true;
    selectStop(stopKey(stop));
    requestAnimationFrame(()=>{
      const row=Array.from(otherStops.current?.querySelectorAll('[data-route-key]')||[])
        .find(el=>el.dataset.routeKey===String(stopKey(stop)));
      const heading=row?.querySelector('summary');
      heading?.focus({preventScroll:true});
      heading?.scrollIntoView({block:'start'});
    });
  }
  function reviewCompletedStop() {
    if(otherStops.current)otherStops.current.open=true;
    selectStop(stopKey(lastFinished));
    requestAnimationFrame(() => {
      completedHeading.current?.focus({preventScroll:true});
      completedHeading.current?.scrollIntoView({block:'start'});
    });
  }

  useEffect(() => {
    // A fresh page opens at the right stage without moving the driver's scroll.
    const previous = previousStage.current;
    previousStage.current = {stageCount, routeReady:Boolean(route?.length), status};
    const justAccepted = previous?.status === 'Needs your review' && accepted;
    const advanced = previous?.routeReady && stageCount > previous.stageCount;
    if ((!justAccepted && !advanced) || !card.current?.open ||
        !currentHeading.current || document.querySelector('dialog[open]')) return;
    if (document.activeElement !== document.body && !card.current.contains(document.activeElement)) return;
    currentHeading.current.focus({preventScroll:true});
    (progressStrip.current?.childElementCount ? progressStrip.current : currentHeading.current).scrollIntoView({block:'start'});
  }, [stageCount, currentKey, route?.length, accepted, status]);
  useEffect(() => {
    if (!completed || !route?.length) return;
    const url=new URL(window.location.href);
    const target=detentionFromUrl(url);
    if (target?.loadId!==load.id || target.operatorId!==load.operator_id || !route.some(s=>s.key===target.stopKey)) return;
    if (!cardOpen) {setCardDisclosure({category,open:true});return;}
    const control=document.getElementById('rr-detention-'+load.id+'-'+target.stopKey);
    if (!control) return;
    for (let parent=control.closest('details');parent;parent=parent.parentElement?.closest('details')) parent.open=true;
    control.scrollIntoView({block:'center'});
    for (const name of ['detentionLoad','detentionStop','detentionOperator']) url.searchParams.delete(name);
    window.history.replaceState(window.history.state,'',url);
  }, [completed,route,load.id,load.operator_id,cardOpen,category]);
  function endpoint(stop, fallback) {
    return locality(stop?.address) || locality(fallback) || stop?.place || stop?.address || fallback;
  }
  const routeTitle = [endpoint(stops[0], load.pickup_address), endpoint(stops.at(-1), load.delivery_address)].filter(Boolean).join(' → ');
  const loadIdentity = [load.broker_name, load.load_number && '#' + load.load_number].filter(Boolean).join(' · ');
  const finishStatus = stop => stop.finishHeld ? 'Finish needs attention' : 'Finish saved · Sync pending';
  const stage = focus ? (needsCorrection(focus) ? 'POD correction' : !active ? status :
    focus.finishPending ? finishStatus(focus) :
    focus===reopened ? 'Loading in progress' : focus.doneAt || (!focus.terminalWorkflow && focus.pods?.some(p => !p.rejected)) ? 'Stop complete' :
    reportedAt(focus) ? 'At ' + focus.kind : 'Next: ' + focus.kind) : (active ? 'Route pending' : status);
  const attention = correction || Boolean(correctionStop);
  const showCheck = completed && !cancelled;
  const issues = attention && !completionIssues.some(issue => /\bPOD\b.*\bcorrection\b/i.test(issue))
    ? [...completionIssues, 'POD correction'] : completionIssues;
  const deliveryStop = stops.filter(stop=>stop.kind==='delivery').at(-1);
  const completedDate = finishedAt!=null ? when(new Date(finishedAt).toISOString(),deliveryStop?.zone || load.delivery_timezone) :
    load.actual_delivery_date ? new Date(load.actual_delivery_date+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}) : '';
  const showHistoryDetail=completed && !cancelled && route?.length>0;
  const historyTools=stop=>stopControls?.(stop,stopLabel(stop),brokerAction?.(stop,stopPresentation(load,stop,stops).facilityCalls));
  function renderStop(stop) {
    const isPickup = stop.kind === 'pickup';
    const label = stopLabel(stop);
    const trainingPlace = isPickup ? 'Rockford Foam' : 'Owens Corning · Tallmadge Plant';
    const {key,...details} = stop;
    const finished = isFinished(stop);
    const view = stopPresentation(load,stop,stops);
    const phoneTools = brokerAction?.(stop,view.facilityCalls);
    const progress = stop===reopened ? 'Loading in progress' : needsCorrection(stop) ? 'POD correction' : hasIssue(stop) ? (isPickup ? 'Completion missing' : 'POD missing') : finished ? 'Completed' :
      stop.arrivalNeedsReview ? 'Review arrival' : stop.finishPending ? finishStatus(stop) : reportedAt(stop) ? 'Arrived' : stop === expected ? 'Next stop' : 'Upcoming';
    const primary=focused && stop===first;
    const next=primary && isPickup && stops.slice(stops.indexOf(stop)+1).find(item=>!isFinished(item));
    const nextView=next && stopPresentation(load,next,stops);
    const nextPlace=nextView && (locality(nextView.address)||nextView.place);
    const onsite=Boolean(reportedAt(stop) || stop.terminalProgress?.checkedInAt || stop.pickupReopened);
    const contactRow=phoneTools && <div className={css.contactRow} role="group" aria-label={label+' phone numbers'}>{phoneTools}</div>;
    const paperwork=Boolean(isPickup && active && (stop.terminalProgress?.checkedInAt || stop.pickupReopened) && !stop.arrivalNeedsReview);
    return <TrainingStop paperwork={paperwork} key={stopKey(stop)} {...details} routeKey={stopKey(stop)}
      memo={primary && <LoadMemo load={load} stop={stop}/>}
      plan={primary && <RemainingStops stops={stops} focus={stop} legs={overview.metrics.legs} load={load}
        isFinished={isFinished} onSelect={showStop} formatTime={when} locality={locality}/>}
      focused={primary} nextPlace={nextPlace} onsite={onsite} count={isPickup?pickups:deliveries} contacts={primary?contactRow:null} label={label} current={stop === first}
      position={stops.indexOf(stop) + 1} total={stops.length} expanded={expandedKey === stopKey(stop)}
      onExpand={() => selectStop(stopKey(stop))} onCollapse={() => selectStop(stopKey(stop) === currentKey ? null : currentKey)}
      summaryRef={stop === first ? currentHeading : stop === lastFinished ? completedHeading : undefined} finished={finished} progress={progress} view={view} guided={Boolean(stop.key && (arrivalActive || stop.arrivedAt))} place={view.place || (rehearsal ? trainingPlace : null)}>
      {!primary && !paperwork && contactRow}
      {stop.key && stopControls ? stopControls(stop,label,!primary && paperwork?phoneTools:null,primary && !queued) : null}
      {rehearsal && !isPickup && <p className={css.note}>Check in at <b>Lot 2</b>. Wait for release before going to the plant.</p>}
    </TrainingStop>;
  }
  const metrics=showMileage && <LoadTripMetrics load={load} overview={overview} main={!isCompact} gross={gross} renderRatePrice={active && renderRatePrice}
    onDetails={()=>{
      if (!detailsRef.current) return;
      detailsRef.current.open=true;
      detailsRef.current.querySelector('summary')?.focus({preventScroll:true});
      detailsRef.current.scrollIntoView({block:'start'});
    }}/>;
  return <details data-overview={showMileage || undefined} data-focused={focused || undefined} ref={card} className={css.card} open={cardOpen} data-queue={queued ? displayMode : undefined} data-compact={isCompact || undefined} data-complete={showCheck || undefined}
    onToggle={event => {
      if(event.target===event.currentTarget)onOpenChange?.(event.currentTarget.open);
      if (event.target === event.currentTarget && event.currentTarget.open && !cardOpen) setCardDisclosure({category,open:true});
    }}>
    <summary className={css.summary} onClick={event => {
      event.preventDefault();
      setCardDisclosure({category,open:!event.currentTarget.parentElement.open});
    }}>
      {isCompact ? <>
        <strong className={css.historyName}>{(cancelled ? loadIdentity || routeTitle : routeTitle || loadIdentity) || 'Load'}</strong>
        <span className={css.historyState} data-attention={cancelled || undefined}>
          {cancelled ? 'Cancelled' : <><StopIcon kind="done"/><span className={css.visuallyHidden}>Completed</span></>}
        </span>
        {!cancelled && (completedDate || load.load_number) && <span className={css.historyMeta}>{[completedDate,load.load_number && '#'+load.load_number].filter(Boolean).join(' · ')}</span>}
        {showCheck && issues.length > 0 && <span className={css.completionIssues}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d="m12 3 10 18H2zM12 9v5M12 17h.01"/>
          </svg>
          <span>{issues.join(' · ')}</span>
        </span>}
      </> : <>
      <span className={css.loadLine}>
        <span className={css.id}>{load.load_number ? 'Load #'+load.load_number : load.broker_name}</span>
        {focused && cardOpen && <span className={css.track} aria-label={finishedCount+' of '+stops.length+' stops complete'} role="img">
          {stops.map(stop => <span key={stopKey(stop)} data-stage={isFinished(stop) ? 'done' : stop === first ? 'current' : undefined}/>)}
        </span>}
        <span className={css.status} data-accepted={accepted || pickedUp}>{badge}</span>
      </span>
      <strong className={css.route}>{routeTitle || load.load_number}</strong>
      <span className={css.detentionSummary} ref={setDetentionSummary}/>
      {podStatus && (!focused || !cardOpen || correction) && <strong>{podStatus}</strong>}
      <span className={css.next}>{focus ? stage : 'Pickup'} <b>{focus ? focus.schedule || when(focus.at, focus.zone) : when(load.pickup_at, load.pickup_timezone)}</b></span>
      {displayMode==='featured-next' && !cardOpen && <span className={css.previewAction}>View pickup</span>}
      </>}
    </summary>
    <div className={css.inside}>
      {isCompact && routeTitle && loadIdentity && <strong className={css.historyDetail}>{cancelled ? routeTitle : loadIdentity}</strong>}
      {metrics}
      {active && stops.length > 0 && <div ref={progressStrip} className={css.progress} aria-label="Route progress">
        {!focused && lastFinished && <button type="button" className={css.completedShortcut} onClick={reviewCompletedStop}
          aria-label={'Review completed ' + stopLabel(lastFinished).toLowerCase()}>
          <StopIcon kind="done"/>{stopLabel(lastFinished)} done
        </button>}
        {!focused && <><div className={css.track} aria-hidden="true">
          {stops.map(stop => <span key={stopKey(stop)} data-stage={isFinished(stop) ? 'done' : stop === first ? 'current' : undefined}/>)}
        </div>
        <small>{finishedCount} of {stops.length} stops complete</small></>}
        {syncing.length > 0 && <small role="status">{syncing.map(stopLabel).join(', ')} · Finish saved · Sync pending</small>}
        {nextDelivery && <small>Earlier delivery paperwork still open</small>}
        {pickupReceipt && <strong role="status" className={css.pickupReceipt}>✓ {pickupReceipt.label} · {pickupReceipt.receipt}</strong>}
      </div>}
      {!stops.length && <p role="status">Loading route…</p>}
      {cardOpen&&completed&&!cancelled&&completedActions&&<div className={css.controls}>{completedActions}</div>}
      {cardOpen&&completed&&!cancelled&&invoiceAction&&<div className={css.controls}>{invoiceAction}</div>}
      {showHistoryDetail ? cardOpen && <CompletedLoadDetail load={load} routeTitle={routeTitle} stops={stops} documents={documents} pods={pods || []}
        finishedAt={finishedAt} driverPreview={driverPreview} initialStopKey={issueStop?.key}
        renderIssue={stop=>hasIssue(stop) || needsCorrection(stop) || stop===missingPod ? historyTools(stop) : null}
        renderTools={historyTools}/> : <DetentionSummaryTarget.Provider value={detentionSummary}><ol className={css.timeline} role="list" aria-label="Route stops">
        {(focused?[first]:displayed).map(renderStop)}
      </ol>
      {focused && stops.length>1 && <details ref={otherStops} className={css.otherStops}
        onToggle={event=>{
          if(event.target===event.currentTarget&&!event.currentTarget.open&&expandedKey&&expandedKey!==currentKey)selectStop(currentKey);
        }}>
        <summary>Trip progress <small>{finishedCount} of {stops.length} done{deliveries>0 && ' · '+stops.filter(s=>s.kind==='delivery' && s.pods?.some(p=>!p.rejected&&!p.pendingSync&&!p.pending&&!p.localOnly&&p.is_current!==false)).length+'/'+deliveries+' PODs'}</small></summary>
        {driverPreview && stops.map(stop=>{
          const progress=stop.terminalProgress;
          const files=stop.kind==='pickup'?stop.bolFiles:stop.pods;
          if(!progress?.manuallySentAt || !progress.manuallySentDocumentId ||
             !files?.some(file=>file.id===progress.manuallySentDocumentId && !file.rejected && file.is_current!==false))return null;
          return <p key={stop.key} className={css.officeReport}>{stopLabel(stop)} · Marked sent by office · {stopArrivalTime(progress.manuallySentAt,stop.zone)}</p>;
        })}
        <ol className={css.timeline} role="list" aria-label="Other stops">{displayed.slice(1).map(renderStop)}</ol>
      </details>}
      </DetentionSummaryTarget.Provider>}
      {routeError && <p role="alert">Could not load the full route. Refresh to try again.</p>}
      {!focused && <div className={css.controls}>{!active && rateConAction}{controls}</div>}
      <details ref={detailsRef} className={css.more}><summary>Load Details</summary><div className={css.detailContent}>
      {active && rateConAction}
      {focused && <><strong>{routeTitle}</strong><div className={css.controls}>{controls}</div></>}
      {load.broker_name && <p>Broker · {load.broker_name}</p>}
      <div className={css.gross}><span>Load gross</span><b>{gross}</b></div>
      {children}</div></details>
    </div>
  </details>;
}
