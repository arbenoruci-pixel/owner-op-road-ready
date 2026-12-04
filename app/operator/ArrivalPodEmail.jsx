'use client';

import React, {useEffect, useRef, useState} from 'react';
import ArrivalPodShare from './ArrivalPodShare.jsx';
import {arrivalDraftWithPods} from './stopGuide.js';
import css from './stopArrivalGuide.module.css';

const serverStates = new Set(['ready','accepted','review','preparing','sending','retry','unavailable','attachment_limit']);

async function requestMail(client, payload, statusOnly) {
  try {
    const {data,error} = await client.functions.invoke('rr-arrival-pod-mail', {
      body:statusOnly ? {...payload,statusOnly:true} : payload,
      timeout:45000,
    });
    if (error) {
      const status = error.context?.status;
      if ([400,401,403,409].includes(status)) return 'stale';
      if (!statusOnly && status === 413) return 'attachment_limit';
      if (!statusOnly && [404,405].includes(status)) return 'unavailable';
      return 'unknown';
    }
    return data?.recipient?.toLowerCase() === payload.recipient.toLowerCase() && serverStates.has(data.status)
      ? data.status : 'unknown';
  } catch { return 'unknown'; }
}

function PodDelivery({client, loadId, stopKey, at, synced, isBroker, open, draft, selected, onBusy}) {
  const [state,setState] = useState('ready');
  const [busy,setBusy] = useState(false);
  const [personal,setPersonal] = useState(false);
  const [online,setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const lock = useRef(false);
  useEffect(() => {
    if (!open) return;
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return () => { window.removeEventListener('online',update); window.removeEventListener('offline',update); };
  }, [open]);

  async function submit(statusOnly = false) {
    if (!isBroker || !synced || !open || lock.current) return;
    lock.current = true;
    setBusy(true);
    onBusy(true);
    try {
      const result = await requestMail(client,{
        loadId,stopKey,arrivedAt:at,recipient:draft.recipient,documentIds:selected.map(pod => pod.id),
      },statusOnly);
      setState(result);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  if (state === 'accepted') return <p role="status">Email with POD submitted to {draft.recipient}.</p>;
  if (state === 'stale') return <p role="alert">Refresh this load to verify the arrival, broker and selected PODs.</p>;
  if (['review','unknown','preparing','sending'].includes(state)) return <>
    <small role="status">{state === 'sending' || state === 'preparing'
      ? 'This email is already being processed.'
      : 'Delivery is unconfirmed. Check the send status or ask dispatch before sending again.'}</small>
    <button type="button" disabled={busy} onClick={() => submit(true)}>{busy ? 'Checking…' : 'Check send status'}</button>
  </>;

  const fallback = state === 'attachment_limit' || state === 'unavailable' || !online || !synced || !isBroker || personal;
  if (fallback && !busy) return <>
    {state === 'attachment_limit' && <small role="status">Use your email app for this attachment size.</small>}
    {state === 'unavailable' && <small role="status">The Narta sender is unavailable. Use your email app.</small>}
    {open && <ArrivalPodShare client={client} loadId={loadId} selected={selected} draft={draft}/>}
    {personal && isBroker && synced && online && !['attachment_limit','unavailable'].includes(state) &&
      <button type="button" onClick={() => setPersonal(false)}>Use Narta email</button>}
  </>;
  return <>
    <small>From: nartaexpress@hotmail.com</small>
    {state === 'retry' && <small role="alert">Sending failed. Retry or use your email app.</small>}
    <button type="button" className={css.mailAction} disabled={busy} onClick={() => submit()}>
      {busy ? 'Sending…' : 'Send with POD'}
    </button>
    <button type="button" disabled={busy} onClick={() => setPersonal(true)}>Use my email app</button>
  </>;
}

export default function ArrivalPodEmail({client, loadId, stopKey, at, synced, open, isBroker, draft, attachmentDraft, pods}) {
  const [checked,setChecked] = useState(() => pods.map(pod => pod.id));
  const [busy,setBusy] = useState(false);
  const selected = pods.filter(pod => checked.includes(pod.id));
  const message = selected.length ? arrivalDraftWithPods(attachmentDraft,selected) : draft;
  return <>
    <fieldset disabled={busy} className={css.podAttachments}>
      <legend>POD attachments</legend>
      {pods.map(pod => <label key={pod.id}>
        <input type="checkbox" checked={checked.includes(pod.id)} onChange={event => {
          const adding = event.target.checked;
          setChecked(previous => adding ? [...previous,pod.id] : previous.filter(id => id !== pod.id));
        }}/>
        <span>{pod.stopLabel} · {pod.name}</span>
      </label>)}
    </fieldset>
    {message && <div className={css.draftPreview}>
      <strong>{message.subject}</strong>
      <p>{message.body}</p>
    </div>}
    {!draft ? <small>Choose a recipient with a valid email address.</small> : selected.length
      ? <PodDelivery key={JSON.stringify([message.recipient,message.subject,message.body,selected.map(pod => pod.id)])}
          client={client} loadId={loadId} stopKey={stopKey} at={at} synced={synced} isBroker={isBroker}
          open={open} draft={message} selected={selected} onBusy={setBusy}/>
      : <>
          <small>No POD selected.</small>
          <a className={css.mailAction} href={draft.href}>Open in Mail</a>
        </>}
  </>;
}
