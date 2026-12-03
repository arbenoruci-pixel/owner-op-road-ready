'use client';

import React, {useEffect, useRef, useState} from 'react';
import {arrivalEmail, guideStorageKey, requestsBrokerBol, stepPhones, stopArrivalTime, stopGuideItems} from './stopGuide.js';
import {usePendingStop} from './PendingStopArrivals.jsx';
import DetentionReminder from './DetentionReminder.jsx';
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

function InstructionActions({item, load, stop}) {
  function openBol() {
    const panel = document.getElementById('rr-pickup-bol-' + load.id + '-' + stop.key);
    if (!panel) return;
    panel.open = true;
    panel.querySelector('summary')?.focus({preventScroll:true});
    panel.scrollIntoView({block:'center'});
  }
  return <div className={css.actions}>
    <ReadAloud text={item.body}/>
    {stop.kind === 'pickup' && load.load_type === 'FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status) && requestsBrokerBol(item) &&
      <button type="button" onClick={openBol}>Open pickup BOL</button>}
    {stepPhones(item, load).map((phone, i) => <a key={phone.href + i} href={phone.href}>Call {phone.label}</a>)}
    {stepPhones(item, load, 'sms').map((phone, i) => <a key={phone.href + i} href={phone.href}>Text {phone.label}</a>)}
  </div>;
}

function Instructions({items, load, stop, label, arrived, close}) {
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
      <InstructionActions key={index} item={item} load={load} stop={stop}/>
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

export default function StopArrivalGuide({load, stop, label, canArrive, isExpected, recordArrival, onRecorded}) {
  const items = stopGuideItems(load, stop);
  const timed = items.filter(item => /\b(?:ahead|in advance|before arriv\w*|prior to arriv\w*|before check[ -]?in|en route|before pickup|before delivery|minutes? (?:out|away|prior)|hours? (?:out|away|prior))\b/i.test(item.body));
  const localRules = items.filter(item => /^(At this stop|Pickup instruction|Delivery instruction|Reefer instructions)$/i.test(item.label) || /\b(check[ -]?in|dock|gate|appointment|pickup|delivery|temperature|seal|lumpers?)\b/i.test(item.label));
  const priority = [...new Set([...timed, ...localRules])];
  if (!priority.length && items.length) priority.push(items[0]);
  const {queue, pending} = usePendingStop(load.id, stop.key);
  const [saved, setSaved] = useState(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const launcher = useRef(null);
  const arrivedAt = stop.arrivedAt || pending?.arrivedAt || saved?.arrivedAt;
  const notice = stop.officeNotice || pending?.officeNotice || saved?.officeNotice;
  const reportedAt = arrivedAt || pending?.reportedAt;
  const showBroker = canArrive && reportedAt && pending?.state !== 'review';
  const email = showBroker ? arrivalEmail(load, stop, label, reportedAt) : null;
  const available = canArrive && !stop.doneAt && !stop.pods?.length && !stop.arrivalNeedsReview && stop.arrivalEnabled !== false &&
    Object.hasOwn(stop, 'arrivedAt');
  async function arrive() {
    if (!available || reportedAt || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (queue && stop.arrivalTimeEnabled) {
        queue.capture(load.id, stop.key);
      } else {
        const result = await recordArrival();
        if (!result?.arrivedAt) throw Error('Arrival could not be confirmed.');
        setSaved(result);
        onRecorded();
      }
      setConfirm(false);
      setOpen(items.length > 0);
    } catch (failure) {
      setError(/route changed|arrival.*review|stop.*changed/i.test(failure?.message || '') ?
        'This stop changed. Refresh the route before recording arrival.' :
        'Arrival could not be confirmed. Check your connection and retry.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function closeGuide() {
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus({preventScroll:true}));
  }
  if (!reportedAt && !available && !items.length && !stop.arrivalNeedsReview) return null;
  return <div className={css.arrival} data-operator-update-pending={busy || open || confirm ? 'true' : undefined}>
    {!reportedAt && !open && priority.length > 0 && <section className={css.guide} aria-label={label + ' special instructions'} data-priority="true">
      <h4>{timed.length ? 'Before arrival' : label + ' instructions'} <small>· {items.length} total</small></h4>
      {priority.map(item => <div key={item.body} className={css.rule}><p className={css.instruction}>{item.body}</p><InstructionActions item={item} load={load} stop={stop}/></div>)}
      {items.length > priority.length && <small>Open the instructions to review every broker requirement.</small>}
    </section>}
    {arrivedAt && <div className={css.recorded} role="status">
      <strong>Arrived · {stopArrivalTime(arrivedAt, stop.zone)}</strong>
      {noticeStatus[notice] && <small>{noticeStatus[notice]}</small>}
    </div>}
    {stop.arrivalNeedsReview && !arrivedAt && <small role="status">Route changed. Dispatch needs to confirm the earlier arrival.</small>}
    {!arrivedAt && pending?.reportedAt && <div className={css.recorded} role="status">
      <strong>Arrival · {stopArrivalTime(pending.reportedAt, stop.zone)}</strong>
      <small>{pending.state === 'review' ? pending.reason : !pending.durable ? 'Keep RoadReady open. This phone could not save the arrival for later sync.' :
        pending.state === 'local' ? 'Saved on this phone · dispatch not yet notified.' : 'Saved on this phone · dispatch confirmation pending.'}</small>
    </div>}
    {!reportedAt && available && (confirm ? <section className={css.confirm}>
      <strong>Are you at {label.toLowerCase()}{stop.place ? ' · ' + stop.place : ''}?</strong>
      {stop.address && <small>{stop.address}</small>}
      <div className={css.actions}>
        <button type="button" disabled={busy} onClick={() => setConfirm(false)}>Back</button>
        <button type="button" className={css.primary} disabled={busy} onClick={arrive}>{busy ? 'Saving arrival…' : 'Confirm arrival'}</button>
      </div>
    </section> : <button type="button" className={isExpected ? css.primary : undefined} disabled={busy}
        onClick={() => isExpected ? arrive() : setConfirm(true)}>
        {busy ? 'Saving arrival…' : 'Arrived at ' + label.toLowerCase()}
      </button>)}
    {error && <p role="alert">{error}</p>}
    {showBroker && !stop.arrivalNeedsReview && !stop.doneAt && !stop.pods?.length && <DetentionReminder
      load={load} stop={stop} label={label} recordedAt={reportedAt} synced={Boolean(arrivedAt)}/>}
    {showBroker && <div className={css.broker}>
      {email ? <>
        <a href={email.href}>Email broker about arrival</a>
        <small>To: {email.recipient}</small>
      </> : <small>Ask dispatch to confirm the broker email for this load.</small>}
    </div>}
    {items.length > 0 && !open && <button type="button" className={css.ruleLauncher} ref={launcher} onClick={() => setOpen(true)}>
      <span aria-hidden="true">≡</span> {reportedAt ? 'Review stop instructions' : 'Preview stop instructions'} <small>({items.length})</small>
    </button>}
    {open && items.length > 0 && <Instructions key={(reportedAt ? 'arrived' : 'preview') + guideStorageKey(load.id, stop.key, items)}
      items={items} load={load} stop={stop} label={label} arrived={Boolean(reportedAt)} close={closeGuide}/>}
  </div>;
}
