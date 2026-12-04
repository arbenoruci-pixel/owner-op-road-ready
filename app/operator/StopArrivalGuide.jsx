'use client';

import React, {useEffect, useRef, useState} from 'react';
import StopTerminalProgress from './StopTerminalProgress.jsx';
import {arrivalEmail, brokerEmail, facilityEmail, guideStorageKey, requestsBrokerBol, stepPhones, stopArrivalTime, stopGuideItems} from './stopGuide.js';
import {usePendingStop} from './PendingStopArrivals.jsx';
import DetentionReminder from './DetentionReminder.jsx';
import ArrivalPodEmail from './ArrivalPodEmail.jsx';
import {arrivalPods} from './arrivalPods.js';
import css from './stopArrivalGuide.module.css';

function readPosition(key, count) {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isInteger(value) && value >= 0 && value <= count ? value : 0;
  } catch { return 0; }
}

function ReadAloud({text}) {
  const utterance = useRef(null);
  const [status, setStatus] = useState('');
  useEffect(() => () => {
    if (utterance.current && window.speechSynthesis) {
      utterance.current = null;
      window.speechSynthesis.cancel();
    }
  }, []);
  function toggle() {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setStatus('Read aloud is unavailable on this device.');
      return;
    }
    if (utterance.current) {
      utterance.current = null;
      window.speechSynthesis.cancel();
      setStatus('');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const message = new window.SpeechSynthesisUtterance(text);
      message.lang = 'en-US';
      function finish(next) {
        if (utterance.current !== message) return;
        utterance.current = null;
        setStatus(next);
      }
      message.onend = () => finish('');
      message.onerror = e => finish(['interrupted','canceled'].includes(e.error) ? '' : 'Audio unavailable. Tap Read aloud to retry.');
      utterance.current = message;
      setStatus('reading');
      window.speechSynthesis.speak(message);
    } catch {
      utterance.current = null;
      setStatus('Audio unavailable. Tap Read aloud to retry.');
    }
  }
  return <div>
    <button type="button" aria-pressed={status === 'reading'} onClick={toggle}>{status === 'reading' ? 'Stop audio' : 'Read aloud'}</button>
    {status && status !== 'reading' && <small role="status">{status}</small>}
  </div>;
}

function InstructionActions({item, load, stop, readOnly}) {
  function openBol() {
    const panel = document.getElementById('rr-pickup-bol-' + load.id + '-' + stop.key);
    if (!panel) return;
    panel.open = true;
    panel.querySelector('summary')?.focus({preventScroll:true});
    panel.scrollIntoView({block:'center'});
  }
  return <div className={css.actions}>
    <ReadAloud text={item.body}/>
    {!readOnly && stop.kind === 'pickup' && load.load_type === 'FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status) && requestsBrokerBol(item) &&
      <button type="button" onClick={openBol}>Open pickup BOL</button>}
    {stepPhones(item, load).map((phone, i) => <a key={phone.href + i} href={phone.href}>Call {phone.label}</a>)}
    {stepPhones(item, load, 'sms').map((phone, i) => <a key={phone.href + i} href={phone.href}>Text {phone.label}</a>)}
  </div>;
}

function Instructions({items, load, stop, label, arrived, readOnly, close}) {
  const storageKey = guideStorageKey(load.id, stop.key, items);
  // Viewing instructions before arrival never marks them reviewed.
  const [index, setIndex] = useState(() => arrived ? readPosition(storageKey, items.length) : 0);
  const heading = useRef(null);
  const item = items[index];
  function go(next) {
    setIndex(next);
    if (arrived) {
      try { window.localStorage.setItem(storageKey, String(next)); } catch { /* private browsing */ }
    }
    heading.current?.focus({preventScroll:true});
  }
  return <section className={css.guide} aria-label={label + ' instructions'}>
    <div className={css.heading}>
      <h4 ref={heading} tabIndex="-1">{label} instructions</h4>
      <button type="button" aria-label={'Close ' + label.toLowerCase() + ' instructions'} onClick={close}>Close</button>
    </div>
    {item ? <>
      <small>Step {index + 1} of {items.length}{item.label !== item.body && ' · ' + item.label}</small>
      <p className={css.instruction} aria-live="polite">{item.body}</p>
      <InstructionActions key={index} item={item} load={load} stop={stop} readOnly={readOnly}/>
      <div className={css.actions}>
        {index > 0 && <button type="button" onClick={() => go(index - 1)}>Back</button>}
        <button className={css.primary} type="button" onClick={() => go(index + 1)}>
          {arrived ? (index + 1 === items.length ? 'Finish review' : 'Reviewed · next') : (index + 1 === items.length ? 'Finish preview' : 'Next')}
        </button>
      </div>
    </> : <>
      <p role="status">{arrived ? 'Instructions reviewed.' : 'End of preview.'}</p>
      <button type="button" onClick={() => go(0)}>Review again</button>
    </>}
  </section>;
}

const noticeStatus = {
  queued:'Dispatch email queued.',
  submitted:'Dispatch email submitted.',
  review:'Dispatch email needs office review.',
};

function ActionIcon({mail = false}) {
  return <svg className={css.actionIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {mail ? <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></>
      : <><path d="M19 10c0 4.5-7 11-7 11S5 14.5 5 10a7 7 0 1 1 14 0Z"/><path d="m9.5 10 1.5 1.5 3.5-3.5"/></>}
  </svg>;
}

function ArrivalEmailSheet({client, load, route, stop, label, at, synced, open, close, status, automaticBrokerNotice}) {
  const dialog = useRef(null);
  const facility = stop.kind === 'pickup' ? 'Shipper' : 'Receiver';
  const assigned = brokerEmail(load);
  const listedFacility = facilityEmail(stop);
  const [recipientRole, setRecipientRole] = useState(automaticBrokerNotice ? 'facility' : 'broker');
  const [enteredAddress, setEnteredAddress] = useState(null);
  const facilityAddress = enteredAddress ?? listedFacility;
  const isBroker = !automaticBrokerNotice && recipientRole === 'broker';
  const draft = arrivalEmail(load, stop, label, at, isBroker ? assigned : facilityAddress);
  const pods = arrivalPods(route || [stop], stop, isBroker ? 'broker' : 'facility');
  // Office mail uses the verified route stop. The navigation address shown
  // elsewhere on the card may include a display-only correction.
  const attachmentDraft = isBroker && pods.length
    ? arrivalEmail(load, route?.find(item => item.key === stop.key) || stop, label, at, assigned) : draft;

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, [open]);

  return <dialog ref={dialog} className={css.mailDialog} aria-label="Arrival email" data-operator-update-pending={open ? 'true' : 'false'}
    onCancel={event => {event.preventDefault(); close();}}>
    <div className={css.sheetBody}>
      <header className={css.sheetHeading}>
        <h3>Arrival email</h3>
        <button type="button" onClick={close} aria-label="Close arrival email">Close</button>
      </header>
      <div className={css.sheetStop}>
        <strong>{stop.place || label}</strong>
        <span>{label} · {stopArrivalTime(at, stop.zone)}</span>
        {status && <small role="status">{status}</small>}
      </div>
      <div role="group" aria-label="Email recipient" className={css.recipientChoice}>
        {!automaticBrokerNotice && <button type="button" aria-pressed={isBroker} onClick={() => setRecipientRole('broker')}>Assigned broker</button>}
        <button type="button" aria-pressed={!isBroker} onClick={() => setRecipientRole('facility')}>{facility}</button>
      </div>
      {isBroker ? assigned && <p className={css.recipientAddress}>To: {assigned}</p>
        : <label>{facility} email
          <input type="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            value={facilityAddress} placeholder="Enter the facility’s email address"
            onChange={event => setEnteredAddress(event.target.value)}/>
          {facilityAddress.trim() && !draft && <small>Enter one complete email address.</small>}
        </label>}
      {!assigned && (isBroker || !draft) && <small>Ask dispatch to confirm the broker email for this load.</small>}
      {!pods.length && draft && <div className={css.draftPreview}>
        <strong>{draft.subject}</strong>
        <p>{draft.body}</p>
      </div>}
      {pods.length ? <ArrivalPodEmail
        key={JSON.stringify([load.id, stop.key, recipientRole, at, pods.map(pod => [pod.id,pod.stopKey])])}
        client={client} loadId={load.id} stopKey={stop.key} at={at} synced={synced}
        open={open} draft={draft} attachmentDraft={attachmentDraft} isBroker={isBroker} pods={pods}/>
        : <>
          {stop.kind === 'delivery' && <small>No saved POD for {isBroker ? 'this arrival' : label.toLowerCase()}.</small>}
          {draft ? <a className={css.mailAction} href={draft.href}><ActionIcon mail/> Open in Mail</a>
            : <button className={css.mailAction} disabled type="button"><ActionIcon mail/> Open in Mail</button>}
          <small className={css.mailHint}>Review and send in your email app.</small>
        </>}
    </div>
  </dialog>;
}

export default function StopArrivalGuide({client, load, route, stop, label, canArrive, isExpected, beforeArrival, recordArrival, onRecorded, completionAction, quickTools, openPaperwork, canFile, readOnly=false}) {
  const items = stopGuideItems(load, stop);
  const timed = items.find(item => /\b(?:ahead|in advance|before arriv\w*|prior to arriv\w*|before check[ -]?in|en route|before pickup|before delivery|minutes? (?:out|away|prior)|hours? (?:out|away|prior))\b/i.test(item.body));
  const localRule = items.find(item => /^(At this stop|Pickup instruction|Delivery instruction|Reefer instructions)$/i.test(item.label) || /\b(check[ -]?in|dock|gate|appointment|pickup|delivery|temperature|seal|lumpers?)\b/i.test(item.label));
  const priority = timed || localRule || items[0];
  const {queue, pending} = usePendingStop(load.id, stop.key);
  const [saved, setSaved] = useState(null);
  const [detentionCheckIn,setDetentionCheckIn]=useState(null);
  const [open, setOpen] = useState(false);
  const [mailOpen, setMailOpen] = useState(false);
  const mailLauncher = useRef(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const launcher = useRef(null);
  const arrivedAt = stop.arrivedAt || pending?.arrivedAt || saved?.arrivedAt;
  const notice = stop.officeNotice || pending?.officeNotice || saved?.officeNotice;
  const reportedAt = arrivedAt || pending?.reportedAt;
  const showEmail = Boolean(reportedAt && !stop.arrivalNeedsReview && pending?.state !== 'review');
  const officeStatus = arrivedAt ? noticeStatus[notice] : pending?.state === 'review' ? pending.reason :
    pending?.durable === false ? 'Keep RoadReady open. This phone could not save the arrival for later sync.' :
      pending?.state === 'local' ? 'Saved on this phone · dispatch not yet notified.' : 'Saved on this phone · dispatch confirmation pending.';
  const facility = stop.kind === 'pickup' ? 'shipper' : 'receiver';
  const available = canArrive && !stop.doneAt && !stop.pods?.length && !stop.arrivalNeedsReview && stop.arrivalEnabled !== false &&
    Object.hasOwn(stop, 'arrivedAt');
  async function arrive() {
    if (readOnly || !available || reportedAt || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (beforeArrival && !await beforeArrival()) return;
      if (queue && stop.arrivalTimeEnabled) {
        queue.capture(load.id, stop.key, stop.autoBrokerArrivalEnabled === true);
      } else {
        const result = await recordArrival();
        if (!result?.arrivedAt) throw Error('Arrival could not be confirmed.');
        setSaved(result);
        onRecorded();
      }
      setConfirm(false);
    } catch (failure) {
      setError(/route changed|arrival.*review|stop.*changed/i.test(failure?.message || '') ?
        'This stop changed. Refresh the route before recording arrival.' :
        'Arrival could not be confirmed. Check your connection and retry.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function closeEmail() {
    setMailOpen(false);
    requestAnimationFrame(() => {
      const button = mailLauncher.current;
      if (!button) return;
      button.focus({preventScroll:true});
      const box = button.getBoundingClientRect();
      const dock = document.querySelector('[data-operator-navigation]')?.getBoundingClientRect();
      const bottom = dock && dock.top > 0 ? Math.min(window.innerHeight,dock.top) : window.innerHeight;
      if (box.top < 0 || box.bottom > bottom) button.scrollIntoView({block:'center',behavior:'instant'});
    });
  }
  function closeGuide() {
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus({preventScroll:true}));
  }
  const finish = completionAction?.(Boolean(!arrivedAt && ['local','checking'].includes(pending?.state)));
  const useTerminal = Boolean(Object.hasOwn(stop,'terminalRules') && !stop.arrivalNeedsReview && (reportedAt || available));
  const brokerNotice = stop.brokerArrivalNotice || saved?.brokerArrivalNotice || pending?.brokerArrivalNotice;
  const brokerStatus = ({queued:'Broker arrival email queued.',submitted:'Broker arrival email submitted.',review:'Broker arrival email needs office review.',missing:'Broker email missing · ask dispatch.'})[brokerNotice];
  const automaticBrokerNotice = Boolean(brokerNotice || pending?.autoBrokerArrival);
  if (!reportedAt && !available && !items.length && !stop.arrivalNeedsReview) return <>{quickTools}{finish}</>;
  return <div className={css.arrival} data-operator-update-pending={busy || open || mailOpen || confirm ? 'true' : undefined}>
    {stop.arrivalNeedsReview && !arrivedAt && <small role="status">Route changed. Dispatch needs to confirm the earlier arrival.</small>}
    {!reportedAt && available && (confirm ? <section className={css.confirm}>
      <strong>Are you at {label.toLowerCase()}{stop.place ? ' · ' + stop.place : ''}?</strong>
      {stop.address && <small>{stop.address}</small>}
      <div className={css.actions}>
        <button type="button" disabled={busy} onClick={() => setConfirm(false)}>Back</button>
        <button type="button" className={css.primary} disabled={busy} onClick={arrive}>{busy ? 'Saving arrival…' : 'Confirm arrival'}</button>
      </div>
    </section> : <button type="button" className={css.arriveAction} data-primary-stop-action="" data-expected={isExpected || undefined} disabled={busy || readOnly}
        onClick={() => isExpected ? arrive() : setConfirm(true)}>
        <ActionIcon/>{busy ? 'Saving arrival…' : 'Arrive at ' + facility}
      </button>)}
    {error && <p role="alert">{error}</p>}
    {useTerminal && reportedAt && <StopTerminalProgress client={client} load={load} route={route} stop={stop} label={label}
      synced={Boolean(arrivedAt)} readOnly={readOnly} onChanged={onRecorded} openPaperwork={openPaperwork} canFile={canFile} detentionCheckIn={detentionCheckIn}/>}
    {showEmail && <>
      <button type="button" className={css.emailAction} ref={mailLauncher} disabled={readOnly} aria-haspopup="dialog" onClick={() => setMailOpen(true)}>
        <ActionIcon mail/> {automaticBrokerNotice ? 'Email '+facility : 'Email arrival update'}
      </button>
      {!readOnly && <ArrivalEmailSheet client={client} load={load} route={route} stop={stop} label={label}
        at={reportedAt} synced={Boolean(arrivedAt)} open={mailOpen} close={closeEmail} status={officeStatus} automaticBrokerNotice={automaticBrokerNotice}/>}
    </>}
    {quickTools}
    {reportedAt && !useTerminal && finish}
    {reportedAt && <div className={css.recorded} role="status">
      <strong>{arrivedAt ? 'Arrived' : 'Arrival reported'} · {stopArrivalTime(reportedAt, stop.zone)}</strong>
      {officeStatus && <small>{officeStatus}</small>}
      {brokerStatus && <small>{brokerStatus}</small>}
    </div>}
    {!reportedAt && !open && priority && <section className={css.guide} aria-label={label + ' special instructions'} data-priority="true">
      <h4>{timed ? 'Before arrival' : label + ' instructions'}</h4>
      <p className={css.instruction}>{priority.body}</p>
      <InstructionActions item={priority} load={load} stop={stop} readOnly={readOnly}/>
    </section>}
    <div className={css.stopFollowUp}>
      {items.length > 0 && !open && <button type="button" className={css.ruleLauncher} ref={launcher} onClick={() => setOpen(true)}>
        <span aria-hidden="true">≡</span> {reportedAt ? 'Review stop instructions' : 'Preview stop instructions'} <small>({items.length})</small>
      </button>}
      {open && items.length > 0 && <Instructions key={(reportedAt ? 'arrived' : 'preview') + guideStorageKey(load.id, stop.key, items)}
        items={items} load={load} stop={stop} label={label} arrived={Boolean(reportedAt) && !readOnly} readOnly={readOnly} close={closeGuide}/>}
      {showEmail && !readOnly && canArrive && !stop.doneAt && !stop.terminalProgress?.handledAt && !stop.pods?.length && <DetentionReminder
        load={load} stop={stop} label={label} recordedAt={stop.terminalProgress?.checkedInAt || reportedAt} synced={Boolean(arrivedAt)} onCheckInTime={setDetentionCheckIn}/>}
    </div>
    {!reportedAt && !useTerminal && finish}
  </div>;
}
