'use client';

import React, {useEffect, useRef, useState} from 'react';
import PilotRateconReview from './PilotRateconReview.jsx';
import StopTerminalProgress from './StopTerminalProgress.jsx';
import {arrivalEmail, brokerEmail, facilityEmail, guideStorageKey, requestsBrokerBol, stepPhones, stopArrivalTime, stopGuideItems} from './stopGuide.js';
import {usePendingStop} from './PendingStopArrivals.jsx';
import DetentionReminder from './DetentionReminder.jsx';
import BrokerEmail from './BrokerEmail.jsx';
import ArrivalPodEmail from './ArrivalPodEmail.jsx';
import {arrivalPods} from './arrivalPods.js';
import css from './stopArrivalGuide.module.css';
import {stopEssentials,stopPreviewItems} from './stopEssentials.js';

function readPosition(key, count) {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isInteger(value) && value >= 0 && value <= count ? value : 0;
  } catch { return 0; }
}

function ReadAloud({text, all=false}) {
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
      const chunks = text.match(/.{1,180}(?:\s+|$)|.{1,180}/gs) || [];
      let index = 0;
      function speakNext() {
        if (index === chunks.length) {
          utterance.current = null;
          setStatus('');
          return;
        }
        const message = new window.SpeechSynthesisUtterance(chunks[index++]);
        message.lang = 'en-US';
        utterance.current = message;
        message.onend = () => { if (utterance.current === message) speakNext(); };
        message.onerror = event => {
          if (utterance.current !== message) return;
          utterance.current = null;
          setStatus(['interrupted','canceled'].includes(event.error) ? '' : 'Audio unavailable. Tap to retry.');
        };
        window.speechSynthesis.speak(message);
      }
      setStatus('reading');
      speakNext();
    } catch {
      utterance.current = null;
      setStatus('Audio unavailable. Tap Read aloud to retry.');
    }
  }
  return <div>
    <button type="button" aria-pressed={status === 'reading'} onClick={toggle}>{status === 'reading' ? 'Stop audio' : all ? 'Read all' : 'Read aloud'}</button>
    {status && status !== 'reading' && <small role="status">{status}</small>}
  </div>;
}

function InstructionActions({item, load, stop, readOnly, inReader=false, close}) {
  function openBol() {
    const panel = document.getElementById('rr-pickup-bol-' + load.id + '-' + stop.key);
    if (!panel) return;
    close?.();
    panel.open = true;
    requestAnimationFrame(() => panel.querySelector('summary')?.focus({preventScroll:true}));
    panel.scrollIntoView({block:'center'});
  }
  return <div className={css.actions}>
    {!inReader && <ReadAloud text={item.body}/>}
    {!readOnly && stop.kind === 'pickup' && load.load_type === 'FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status) && requestsBrokerBol(item) &&
      <button type="button" onClick={openBol}>Open pickup BOL</button>}
    {stepPhones(item, load).map((phone, i) => <a key={phone.href + i} href={phone.href}>Call {phone.label}</a>)}
    {stepPhones(item, load, 'sms').map((phone, i) => <a key={phone.href + i} href={phone.href}>Text {phone.label}</a>)}
  </div>;
}

function instructionCategory(item, stop) {
  const text = item.label + ' ' + item.body;
  if (/\b(?:deduct(?:ed|ion|ions)?|penalt(?:y|ies)|fines?|charge[ -]?backs?|forfeit(?:ed|ure)?)\b/i.test(text)) return ['Penalty / deduction','penalty'];
  if (/reefer|cycle sentry|temperature|continuous mode/i.test(text)) return ['Temperature','warning'];
  if (/^pickup\b/i.test(item.label) || (stop.kind === 'pickup' && item.label === 'At this stop')) return ['Pickup information','pickup'];
  if (/\b(do not|must not|never|prohibited|no onsite waiting)\b/i.test(text)) return ['Restrictions','warning'];
  if (/\b(POD|BOL|paperwork|bill of lading|documents?)\b/i.test(text)) return ['Paperwork','paper'];
  if (/\b(call|text|phone|contact|tracking)\b/i.test(text)) return ['Contact & tracking','contact'];
  if (/\b(check[ -]in|appointment|gate|dock|detention|before arrival)\b/i.test(text)) return ['Timing & check-in','timing'];
  return ['Stop instructions','stop'];
}

function Instructions({client, ratecon, items, load, stop, label, arrived, readOnly, close}) {
  const storageKey = guideStorageKey(load.id, stop.key, items);
  const dialog = useRef(null);
  const [reviewed, setReviewed] = useState(() => arrived && readPosition(storageKey, items.length) === items.length);
  const [large, setLarge] = useState(() => {
    try { return localStorage.getItem('rr:instruction-large') === '1'; } catch { return false; }
  });
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  function resize() {
    setLarge(!large);
    try { localStorage.setItem('rr:instruction-large', large ? '0' : '1'); } catch {}
  }
  function finish() {
    try { localStorage.setItem(storageKey, String(items.length)); } catch {}
    setReviewed(true);
  }
  const groups = [];
  for (const item of items) {
    const body = item.body;
    const [name,tone] = instructionCategory(item, stop);
    const source = item.label === body ? '' : item.label;
    let group = groups.at(-1);
    if (!group || group.name !== name || group.source !== source) {
      group = {name,tone,source,items:[]};
      groups.push(group);
    }
    group.items.push(item);
  }
  const speech = groups.map(group => [group.source, ...group.items.map(i => i.body)].filter(Boolean).join('. ')).join('. ');
  return <dialog ref={dialog} className={css.reader} data-large={large || undefined} aria-label={label+' instructions'}
    onCancel={event => {event.preventDefault();close();}}>
    <header className={css.readerHeader}>
      <div><small>{label}{stop.place && ' · '+stop.place}</small><h2>Driver instructions</h2></div>
      <button type="button" onClick={close} aria-label={'Close '+label.toLowerCase()+' instructions'}>Close</button>
      <div className={css.readerTools}><ReadAloud text={speech} all/>
        {ratecon && <PilotRateconReview client={client} doc={ratecon} driverPreview={readOnly} label="Original rate confirmation"/>}
        <button type="button" aria-pressed={large} onClick={resize}>Larger text</button>
      </div>
    </header>
    <div className={css.readerContent}>
      {groups.map((group,index) => <section className={css.readerGroup} key={index} data-tone={group.tone}>
        <h3>{group.name}</h3>
        {group.source && group.source.toLowerCase() !== group.name.toLowerCase() && <small>{group.source}</small>}
        {group.items.map((item,i) => <div key={i}>
          <p>{item.body.split(/(\$\d[\d,]*(?:\.\d{2})?|\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{6,}\b|\b(?:do not|must not|never|required|must|before arrival|before leaving|check[ -]in|call|POD|BOL|seal|gate|dock)\b|\b\d[\d:,./–-]*(?:\s?(?:AM|PM|°[FC]|minutes?|hours?|lbs?))?\b)/gi).map((part,n) => n%2 ? <strong key={n}>{part}</strong> : part)}</p>
          <InstructionActions item={item} load={load} stop={stop} readOnly={readOnly} inReader close={close}/>
        </div>)}
      </section>)}
      {arrived && (reviewed ? <p role="status">Instructions reviewed ✓</p> : <button type="button" onClick={finish}>Mark instructions reviewed</button>)}
    </div>
  </dialog>;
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

function ArrivalEmailSheet({client, load, route, stop, label, at, synced, open, close, status}) {
  const dialog = useRef(null);
  const facility = stop.kind === 'pickup' ? 'Shipper' : 'Receiver';
  const assigned = brokerEmail(load);
  const listedFacility = facilityEmail(stop);
  const [recipientRole, setRecipientRole] = useState('broker');
  const [enteredAddress, setEnteredAddress] = useState(null);
  const facilityAddress = enteredAddress ?? listedFacility;
  const isBroker = !listedFacility || recipientRole === 'broker';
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
      {listedFacility && <div role="group" aria-label="Email recipient" className={css.recipientChoice}>
        <button type="button" aria-pressed={isBroker} onClick={() => setRecipientRole('broker')}>Assigned broker</button>
        <button type="button" aria-pressed={!isBroker} onClick={() => setRecipientRole('facility')}>{facility}</button>
      </div>}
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

export default function StopArrivalGuide({focused=false,pickupWizard,pickupContacts,client, ratecon, load, route, stop, label, canArrive, isExpected, beforeArrival, recordArrival, onRecorded, completionAction, quickTools, openPaperwork, canFile, readOnly=false}) {
  const items = stopGuideItems(load, stop);
  const preview = stopPreviewItems(items);
  const timed = preview.find(item => /\b(?:ahead|in advance|before arriv\w*|prior to arriv\w*|before check[ -]?in|en route|before pickup|before delivery|minutes? (?:out|away|prior)|hours? (?:out|away|prior))\b/i.test(item.body));
  const localRule = preview.find(item => /^(At this stop|Pickup instruction|Delivery instruction|Reefer instructions)$/i.test(item.label) || /\b(check[ -]?in|dock|gate|appointment|pickup|delivery|temperature|seal|lumpers?)\b/i.test(item.label));
  const priority = timed || localRule || preview[0];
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
  const arrivalHeld = stop.arrivalNeedsReview || pending?.state==='review';
  const arrivalReady = Boolean(reportedAt && !arrivalHeld);
  const officeStatus = arrivalHeld ? pending?.reason || 'Check the saved arrival with dispatch.' :
    queue?.localFirst&&pending?.state!=='confirmed'&&pending?'Saved · updates send automatically':arrivedAt ? noticeStatus[notice] :
    pending?.durable === false ? 'Keep RoadReady open. This phone could not save the arrival for later sync.' :
      pending?.state === 'local' ? 'Saved on this phone · dispatch not yet notified.' : 'Saved on this phone · dispatch confirmation pending.';
  const facility = stop.kind === 'pickup' ? 'shipper' : 'receiver';
  const available = canArrive && !stop.doneAt && !stop.pods?.length && !stop.arrivalNeedsReview && stop.arrivalEnabled !== false &&
    Object.hasOwn(stop, 'arrivedAt');
  const combined=Boolean(focused && !readOnly && isExpected && !beforeArrival &&
    stop.arrivalTimeEnabled && stop.workflowRouteVersion && stop.workflowDriverVersion &&
    stop.terminalRules && !stop.terminalProgress?.checkedInAt && queue?.captureWithCheckIn);
  async function arrive(withCheckIn=false) {
    if (readOnly || !available || reportedAt || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (beforeArrival && !await beforeArrival()) return;
      if (queue && stop.arrivalTimeEnabled) {
        if(withCheckIn===true && combined) {
          try {
            await queue.captureWithCheckIn(load.id, stop.key, stop.autoBrokerArrivalEnabled===true,stop);
          } catch(failure) {
            onRecorded?.();
            throw failure;
          }
        } else await queue.capture(load.id, stop.key, stop.autoBrokerArrivalEnabled === true,stop);
        onRecorded?.();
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
        queue?.localFirst?(failure?.message||'Could not save this arrival on this phone. Try again.'):'Arrival could not be confirmed. Check your connection and retry.');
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
  const finish = !arrivalHeld && completionAction?.(Boolean(!arrivedAt && ['local','checking'].includes(pending?.state)));
  const checkedIn=stop.terminalProgress?.checkedInAt;
  const essentials=stopEssentials(focused&&checkedIn?preview.filter(item=>
    !/\b(before|prior to) (?:arriv\w*|check[ -]?in)\b/i.test(item.body) ||
    /\b(seal|temperature|reefer|must not|do not|prohibited|clearance|before leaving)\b/i.test(item.body)):preview,stop);
  const highlight=essentials.length?essentials:!reportedAt&&priority?[{text:priority.body,label:priority.label}]:[];
  const showOffice=focused && readOnly && !stop.doneAt;
  const hasPaper=stop.kind==='pickup'?stop.bolFiles?.length:stop.pods?.some(p=>!p.rejected);
  const officeStep=!reportedAt?'Waiting for arrival':!checkedIn?'Waiting for check-in':
    !stop.terminalProgress?.handledAt?(stop.kind==='pickup'?'Loading':'Unloading'):
    !hasPaper?(stop.kind==='pickup'?'Waiting for BOL':'Waiting for signed POD'):
    stop.terminalRules?.awaitBrokerOk&&!stop.terminalProgress?.brokerOkAt?'Waiting for broker clearance':'Paperwork saved';
  const nextAction=!reportedAt?'Report arrival':!checkedIn?'Confirm check-in':
    !stop.terminalProgress?.handledAt?(stop.kind==='pickup'?'Confirm loading':'Confirm unloading')+(hasPaper?'':' & scan '+(stop.kind==='pickup'?'BOL':'POD')):
    !hasPaper?'Scan '+(stop.kind==='pickup'?'BOL':'signed POD'):stop.terminalRules?.awaitBrokerOk&&!stop.terminalProgress?.brokerOkAt?'Verify broker approval':'Review & finish';
  const useTerminal = Boolean(Object.hasOwn(stop,'terminalRules') && !stop.arrivalNeedsReview && (reportedAt || available));
  const brokerNotice = stop.brokerArrivalNotice || saved?.brokerArrivalNotice || pending?.brokerArrivalNotice;
  const brokerStatus = ({queued:'Broker arrival email queued.',submitted:'Broker arrival email submitted.',review:'Broker arrival email needs office review.',missing:brokerEmail(load)?'Broker email was missing at arrival. A contact is now available.':'Broker email missing · ask dispatch.'})[brokerNotice];
  const facilityNotice = stop.facilityArrivalNotice || saved?.facilityArrivalNotice || pending?.facilityArrivalNotice;
  const facilityStatus = ({queued:'queued.',submitted:'submitted.',review:'needs office review.'})[facilityNotice];
  // Current arrivals use the server queue. Keep the manual draft for older office-only receipts.
  const manualArrival = arrivalReady && !brokerNotice && !facilityNotice && !pending?.autoBrokerArrival && !stop.autoBrokerArrivalEnabled;
  const arrivalDetails=<>
    {manualArrival && !readOnly && <>
      <button type="button" className={css.emailAction} ref={mailLauncher} disabled={readOnly} aria-haspopup="dialog" onClick={() => setMailOpen(true)}>
        <ActionIcon mail/> Email arrival update
      </button>
      {!readOnly && <ArrivalEmailSheet client={client} load={load} route={route} stop={stop} label={label}
        at={reportedAt} synced={Boolean(arrivedAt)&&!stop.localOnly&&(!pending||pending.state==='confirmed')} open={mailOpen} close={closeEmail} status={officeStatus}/>}
    </>}
    {pickupWizard ? <>{pickupContacts}{focused && <BrokerEmail load={load} stop={stop} label={label}/>}</> : quickTools}
    {reportedAt && !focused && !useTerminal && finish}
    {reportedAt && <div className={css.recorded} role="status">
      <strong>{arrivedAt ? 'Arrived' : 'Arrival reported'} · {stopArrivalTime(reportedAt, stop.zone)}</strong>
      {officeStatus && <small>{officeStatus}</small>}
      {brokerStatus && <small>{brokerStatus}</small>}
      {facilityStatus && <small>{stop.kind === 'pickup' ? 'Shipper' : 'Receiver'} arrival email {facilityStatus}</small>}
    </div>}
  </>;
  if (!reportedAt && !available && !items.length && !stop.arrivalNeedsReview) return <>{quickTools}{finish}</>;
  return <div className={css.arrival} data-focused={focused||undefined} data-operator-update-pending={busy || open || mailOpen || confirm ? 'true' : undefined}>
    {stop.arrivalNeedsReview && !arrivedAt && <small role="status">Route changed. Dispatch needs to confirm the earlier arrival.</small>}
    {pickupWizard && pending?.state==='review' && <small role="alert">{officeStatus}</small>}
    {focused && !stop.doneAt && highlight.length>0 && <div className={css.stopBrief} aria-label="Important at this stop">
      {highlight.map(item=><p key={item.text}>{item.text.length<=190?item.text:
        <button type="button" onClick={()=>setOpen(true)}>Read {item.label.toLowerCase()} before continuing</button>}</p>)}
    </div>}
    {showOffice && <section className={css.officeStep} aria-label="Driver progress">
      <small>Dispatch · View only</small>
      <strong>{arrivalHeld?'Arrival needs review':officeStep}</strong>
      {reportedAt && <span>{checkedIn?'Checked in':'Arrived'} · {stopArrivalTime(checkedIn||reportedAt,stop.zone)}</span>}
      {stop.terminalProgress?.handledAt && <span>{stop.kind==='pickup'?'Loaded':'Unloaded'} · {stopArrivalTime(stop.terminalProgress.handledAt,stop.zone)}</span>}
      {!arrivalHeld && <p>Next driver action · {nextAction}</p>}
    </section>}
    {!reportedAt && available && !readOnly && (combined ? <div className={css.arrivalOptions}>
      <button type="button" disabled={busy} onClick={()=>arrive()}>Arrived · Waiting to check in</button>
      <button type="button" disabled={busy} data-primary-stop-action="" onClick={()=>arrive(true)}>
        {busy?'Saving…':'Arrived & checked in'}
      </button>
    </div> : confirm ? <section className={css.confirm}>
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
    {!focused&&!stop.doneAt&&essentials.length>0&&<section className={css.essentials} aria-label="Important at this stop">
      <strong>{stop.terminalProgress?.handledAt?'Before finishing '+(stop.kind==='pickup'?'pickup':'delivery'):'Important at this stop'}</strong>
      {stop.at&&<small>Appointment · {stopArrivalTime(stop.at,stop.zone)}{stop.zone?' · Facility time':' · Verify facility time zone'}</small>}
      {essentials.map(item=><div key={item.text}><b>{item.label}</b><p>{item.text.length<=280?item.text:'Open the full '+item.label.toLowerCase()+' instruction before continuing.'}</p></div>)}
      <button type="button" onClick={()=>setOpen(true)}>Read all stop instructions</button>
    </section>}
    {showOffice ? (pickupWizard && <details className={css.pickupArrival}><summary>Pickup files</summary>{pickupWizard}</details>)
      : (busy && combined) ? <small role="status">Saving arrival…</small>
      : pickupWizard ? React.cloneElement(pickupWizard,{detentionCheckIn}) : useTerminal && reportedAt && <StopTerminalProgress client={client} load={load} route={route} stop={stop} label={label}
      synced={Boolean(arrivedAt)&&!stop.localOnly&&(!pending||pending.state==='confirmed')} readOnly={readOnly} onChanged={onRecorded} openPaperwork={openPaperwork} canFile={canFile} detentionCheckIn={detentionCheckIn}/>}
    {focused && !arrivalHeld && (brokerNotice==='review' || facilityNotice==='review' || notice==='review' || brokerNotice==='missing') &&
      <small role="status">Arrival notice needs dispatch review.</small>}
    {focused && !pickupWizard && reportedAt && !useTerminal && !readOnly && finish}
    {(pickupWizard || focused) && <details className={css.pickupArrival}><summary>{focused?(reportedAt?'Arrival & messages':'Contacts & tools'):'Arrival & contacts'}</summary>
      {arrivalDetails}
    </details>}
    {!pickupWizard && !focused && arrivalDetails}
      {items.length > 0 && !open && <button type="button" className={css.ruleLauncher} aria-haspopup="dialog" ref={launcher} onClick={() => setOpen(true)}>
        <span aria-hidden="true">≡</span> Driver instructions <small>({items.length})</small>
      </button>}
      {open && items.length > 0 && <Instructions key={(reportedAt ? 'arrived' : 'preview') + guideStorageKey(load.id, stop.key, items)}
        client={client} ratecon={ratecon} items={items} load={load} stop={stop} label={label} arrived={Boolean(reportedAt) && !readOnly} readOnly={readOnly} close={closeGuide}/>}
    {!focused && !reportedAt && !open && priority && <section className={css.guide} aria-label={label + ' special instructions'} data-priority="true">
      <h4>{timed ? 'Before arrival' : label + ' instructions'}</h4>
      <p className={css.instruction}>{priority.body}</p>
      <InstructionActions item={priority} load={load} stop={stop} readOnly={readOnly}/>
    </section>}
    <div className={css.stopFollowUp}>
      {arrivalReady && !readOnly && canArrive && !stop.doneAt && !stop.terminalProgress?.handledAt && !stop.pods?.length && <DetentionReminder
        load={load} stop={stop} label={label} recordedAt={stop.terminalProgress?.checkedInAt || reportedAt} synced={Boolean(arrivedAt)&&!stop.localOnly&&(!pending||pending.state==='confirmed')} onCheckInTime={setDetentionCheckIn}/>}
    </div>
    {!reportedAt && !useTerminal && finish}
  </div>;
}
