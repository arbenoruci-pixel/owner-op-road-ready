'use client';

import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {usePortalClient} from './PortalSession.jsx';
import {stepPhones, stopArrivalTime} from './stopGuide.js';
import {checkInInstants, checkInZone, detentionEmail, detentionStage, localCheckInValue} from './detentionReminder.js';
import css from './stopArrivalGuide.module.css';

export const DetentionSummaryTarget = createContext(null);

function CheckInEditor({state, recordedAt, zone, busy, onSave, onCancel}) {
  const displayZone = checkInZone(zone);
  const [value, setValue] = useState(() => localCheckInValue(state.checkInAt, displayZone));
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const choices = checkInInstants(value, displayZone);

  function submit(event) {
    event.preventDefault();
    let instant = choices.length === 1 ? choices[0] : selected;
    if (!instant) {
      setError(choices.length ? 'Choose which occurrence of this time you mean.' : 'Enter a valid date and time at this stop.');
      return;
    }
    if (Date.parse(instant) === Math.floor(Date.parse(recordedAt) / 60000) * 60000) instant = recordedAt;
    if (Date.parse(instant) > Date.parse(recordedAt) || Date.parse(instant) > Date.now()) {
      setError('Enter the time you checked in, at or before the recorded check-in.');
      return;
    }
    void onSave(instant);
  }
  return <form onSubmit={submit} className={css.confirm}>
    <label>Actual check-in · {displayZone}<input type="datetime-local" required value={value}
      onChange={event => {setValue(event.target.value);setSelected('');setError('');}} /></label>
    {choices.length > 1 && <label>This hour occurs twice<select value={selected} onChange={event => {setSelected(event.target.value);setError('');}}>
      <option value="">Choose the stop time</option>
      {choices.map(iso => <option key={iso} value={iso}>{stopArrivalTime(iso,displayZone)}</option>)}
    </select></label>}
    {error && <small role="alert">{error}</small>}
    <div className={css.actions}>
      <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save check-in time'}</button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

export function DetentionCard({state,load,stop,label,now,edit,beginEdit,cancelEdit,busy,saveTime,markContacted,recordedAt}) {
  const summaryTarget = useContext(DetentionSummaryTarget);
  const stage = detentionStage(state, now);
  const notified = stage.kind === 'contacted';
  // Use the server's saved deadline. An explicit broker timer can still start at check-in.
  const company = state.noticeSource === 'company';
  const fromAppointment = company && Date.parse(state.notifyAt)-state.noticeMinutes*60_000 > Date.parse(state.checkInAt);
  const heading = notified ? 'Broker notified' : stage.kind === 'due' ? 'Notify the broker now if still waiting' :
    stage.kind === 'soon' ? (company ? `If still waiting, notify the broker in ${stage.minutes} min` :
      `Broker detention notice due in ${stage.minutes} min`) : 'Detention reminder';
  const email = detentionEmail(load,stop,label,state.checkInAt);
  const phones = stepPhones({label:'Broker contact',body:'Call the broker.'},load);
  const contact = <div className={css.detentionActions}>
    {email && <a href={email.href}><span className={css.contactIcon} aria-hidden="true">✉</span>Email broker about detention</a>}
    {phones.map(phone => <a key={phone.href} href={phone.href}>Call broker · {phone.label}</a>)}
    {!email && !phones.length && <small>Ask dispatch for the broker’s contact information.</small>}
    <button type="button" disabled={busy} onClick={markContacted}><span className={css.contactIcon} aria-hidden="true">✓</span>Mark broker notified</button>
  </div>;
  return <section className={css.guide} aria-label={label + ' detention reminder'} data-detention-stage={stage.kind} data-detaining={!notified && stage.kind !== 'waiting' || undefined}>
    {summaryTarget && ['soon','due'].includes(stage.kind) && createPortal(<strong>{label} · {heading}</strong>,summaryTarget)}
    <h4 role="status">{heading}</h4>
    {notified ? <small>{stopArrivalTime(state.contactedAt,stop.zone)}</small> : <>
      <div className={css.deadline}>{company ? 'Reminder at' : 'Notify by'} <strong>{stopArrivalTime(state.notifyAt,stop.zone)}</strong></div>
      <small>{company ? 'Company reminder' : 'Broker notification rule'} · {state.noticeMinutes} min after {fromAppointment ? 'the appointment' : 'check-in'}</small>
      {company && <small>Confirm the broker’s detention terms.</small>}
      {stage.kind === 'waiting' ? <details><summary>Contact broker early</summary>{contact}</details> : contact}
    </>}
    {state.arrivedAt && Math.abs(Date.parse(state.checkInAt)-Date.parse(state.arrivedAt)) >= 60000 && <>
      <small>Arrived · {stopArrivalTime(state.arrivedAt,stop.zone)}</small>
      {!notified && <small role="status">Arrival and check-in differ. Verify the times and the broker’s rules before claiming detention.</small>}
    </>}
    {!notified && !company && stop.at && Date.parse(stop.at)>Date.parse(state.checkInAt) &&
      <small>Early arrival · Follow the broker’s notice rule and confirm when paid detention starts.</small>}
    <small>Check-in · {stopArrivalTime(state.checkInAt,stop.zone)}</small>
    {!notified && !edit && <button type="button" disabled={busy} onClick={beginEdit}>Correct check-in time</button>}
    {!notified && edit && <CheckInEditor state={state} recordedAt={recordedAt} zone={stop.zone} busy={busy}
      onSave={saveTime} onCancel={cancelEdit}/>}
  </section>;
}

export default function DetentionReminder({load,stop,label,recordedAt,synced,onCheckInTime}) {
  const client = usePortalClient();
  const [state,setState] = useState(null);
  const [error,setError] = useState('');
  const [edit,setEdit] = useState(false);
  const [busy,setBusy] = useState(false);
  const [now,setNow] = useState(Date.now);
  const request = useRef(0);
  const saving = useRef(false);
  const mounted = useRef(false);
  const read = useCallback(async () => {
    if (!synced || saving.current) return;
    const id = ++request.current;
    try {
      const result = await client.rpc('rr_driver_detention_stops',{p_load_id:load.id});
      if (result.error || !Array.isArray(result.data)) throw Error();
      if (id !== request.current || !mounted.current) return;
      const current=result.data.find(item => item.stopKey === stop.key) || null;
      setState(current);
      if (current?.checkInAt) onCheckInTime?.(current.checkInAt);
      setError('');
    } catch {
      if (id === request.current && mounted.current) setError('Could not refresh the detention reminder. Check your connection and the broker’s instructions.');
    }
  }, [client,load.id,stop.key,synced,recordedAt,onCheckInTime]);

  useEffect(() => {
    mounted.current = true;
    if (!synced) return () => { mounted.current = false; };
    const refresh = () => { if (!document.hidden) {setNow(Date.now());void read();} };
    const message = e => { if (e.data?.type === 'RR_DETENTION_REMINDER' && e.data.loadId === load.id) refresh(); };
    refresh();
    const clock = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); },10000);
    const poll = window.setInterval(refresh,60000);
    window.addEventListener('online',refresh);
    window.addEventListener('pageshow',refresh);
    document.addEventListener('visibilitychange',refresh);
    navigator.serviceWorker?.addEventListener('message',message);
    return () => {
      mounted.current = false;
      ++request.current;
      window.clearInterval(clock);window.clearInterval(poll);
      window.removeEventListener('online',refresh);
      window.removeEventListener('pageshow',refresh);
      document.removeEventListener('visibilitychange',refresh);
      navigator.serviceWorker?.removeEventListener('message',message);
    };
  },[synced,read,load.id]);

  async function save(fields) {
    if (saving.current) return;
    saving.current = true;
    ++request.current;
    setBusy(true);setError('');
    try {
      const {data,error:failure} = await client.rpc('rr_update_driver_detention',{p_load_id:load.id,p_stop_key:stop.key,...fields});
      if (failure || data?.stopKey !== stop.key) throw Error();
      if (mounted.current) { setState(data);onCheckInTime?.(data.checkInAt);setEdit(false);setNow(Date.now()); }
    } catch {
      if (mounted.current) setError('Could not confirm this change. Refresh to check its status before trying again.');
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  if (!synced) return <small role="status">Sync this arrival to start detention reminders.</small>;
  return <>
    {state && <DetentionCard state={state} load={load} stop={stop} label={label} now={now} recordedAt={recordedAt}
      edit={edit} beginEdit={() => setEdit(true)} cancelEdit={() => setEdit(false)} busy={busy}
      saveTime={time => save({p_check_in_at:time})} markContacted={() => save({p_contacted:true})}/>}
    {error && <div role="alert">{error} <button type="button" disabled={busy} onClick={read}>Refresh reminder</button></div>}
  </>;
}
