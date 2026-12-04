'use client';

import React, {useEffect, useRef, useState} from 'react';
import {loadArrivalPodFiles} from './arrivalPods.js';
import css from './stopArrivalGuide.module.css';

function DownloadFile({file}) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url && <a href={url} download={file.name}>Save {file.name}</a>;
}

// The parent keys this form by draft and selection. Keep those originals ready
// before the tap, since fetching them during a tap can lose iOS user activation.
export default function ArrivalPodShare({client, loadId, selected, draft, loadFiles=loadArrivalPodFiles, fileKind='POD'}) {
  const [selection] = useState(selected);
  const [attempt, setAttempt] = useState(0);
  const [prepared, setPrepared] = useState(null);
  const [error, setError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState('');
  const inShare = useRef(false);
  const fileLabel = selection.length === 1 ? fileKind : fileKind+'s';

  useEffect(() => {
    let active = true;
    setPrepared(null);
    setError('');
    loadFiles(client, loadId, selection).then(files => {
      if (!active) return;
      const payload = {files, title:draft.subject, text:draft.body};
      let canShare = false;
      try {
        canShare = typeof navigator.share === 'function' && navigator.canShare?.(payload) === true;
      } catch { /* Downloads are also available when a browser rejects this file type. */ }
      setPrepared({payload, canShare});
    }).catch(() => {
      if (active) setError('Could not load and verify the selected '+fileLabel+'. Check your connection and retry.');
    });
    return () => { active = false; };
  }, [client, loadId, selection, attempt, draft.subject, draft.body,loadFiles,fileLabel]);

  async function share() {
    if (!prepared || inShare.current) return;
    inShare.current = true;
    setSharing(true);
    try {
      await navigator.share(prepared.payload);
    } catch (failure) {
      if (failure?.name !== 'AbortError') {
        setError('File sharing is unavailable. Save the originals below to attach them in Mail.');
        setManual(true);
      }
    } finally {
      inShare.current = false;
      setSharing(false);
    }
  }

  async function copyRecipient() {
    try {
      await navigator.clipboard.writeText(draft.recipient);
      setCopied('Recipient copied.');
    } catch {
      setCopied('Press and hold the email address above to copy it.');
    }
  }

  return <section className={css.guide} aria-label="Mail attachments">
    {error && <small role="alert">{error}</small>}
    {!prepared && (error
      ? <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry loading {fileLabel}</button>
      : <small role="status">Preparing {fileLabel}…</small>)}
    {prepared && (prepared.canShare && !manual ? <>
      <small>Copy the recipient, then choose Mail and paste the address in To.</small>
      <button type="button" onClick={copyRecipient}>Copy recipient</button>
      {copied && <small role="status">{copied}</small>}
      <button type="button" className={css.mailAction} disabled={sharing} onClick={share}>Share {fileLabel} in Mail</button>
      <button type="button" onClick={() => setManual(true)}>Save files to attach manually</button>
    </> : <>
      <small>Save each selected file. Open the addressed draft, then attach the saved {fileLabel} in Mail.</small>
      {prepared.payload.files.map((file, index) => <DownloadFile key={selection[index].id} file={file}/>)}
      <a className={css.mailAction} href={draft.href}>Open Mail to attach saved files</a>
    </>)}
  </section>;
}
