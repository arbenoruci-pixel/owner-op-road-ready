'use client';

import React, {useEffect,useRef,useState} from 'react';
import {loadOriginal} from './portalData.js';
import {bolReviewDraft} from './bolReviewEmail.js';
import sheet from './stopArrivalGuide.module.css';
import styles from './bolReviewEmail.module.css';

function OriginalAttachment({client,doc,original,forEmail=true}) {
  const [file,setFile] = useState(null);
  const [failed,setFailed] = useState(false);
  const [version,setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    let url;
    setFailed(false);
    setFile(null);
    async function prepare() {
      const blob = original || await loadOriginal(client,doc);
      if (active) {
        url = URL.createObjectURL(blob);
        setFile(url);
      }
    }
    prepare().catch(() => {if (active) setFailed(true);});
    return () => {active = false; if (url) URL.revokeObjectURL(url);};
  }, [client,doc,original,version]);
  return <div className={styles.file}>
    {file ? <a href={file} download={doc.file_name}>Save original file</a> : failed ?
      <button type="button" onClick={() => setVersion(v => v+1)}>Retry opening original</button> : <small role="status">Opening saved original…</small>}
    {forEmail && <small>Save the file, then attach it to the message in Mail.</small>}
  </div>;
}

export default function BolReviewEmail({client,load,stop,label,review,close,retry}) {
  const dialog = useRef(null);
  const [state,setState] = useState(null);
  const [attach,setAttach] = useState(false);
  const {doc,original,promise} = review;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    setState(null);
    setAttach(false);
    promise.then(result => {if (active) setState(result);});
    return () => {active = false;};
  }, [promise]);

  const attaching = Boolean(attach || state?.attachmentOnly);
  const draft = state && bolReviewDraft({...state,loadNumber:load.load_number,stopLabel:label,place:stop.place,url:attaching ? null : state.url});
  return <dialog ref={dialog} className={sheet.mailDialog} aria-label="BOL review email" data-operator-update-pending="true"
    onCancel={e => {e.preventDefault(); close();}}>
    <div className={sheet.sheetBody}>
      <header className={sheet.sheetHeading}>
        <h3>BOL review email</h3><button type="button" onClick={close} aria-label="Close BOL review email">Close</button>
      </header>
      <div className={sheet.sheetStop}><strong className={styles.saved}>✓ BOL saved to {label.toLowerCase()}</strong><span>{doc.file_name}</span></div>
      {!state && <p role="status">Preparing broker email…</p>}
      {state?.error && <>
        <p role="alert">{state.error}</p>
        <button type="button" onClick={retry}>Retry broker email</button>
        {attach ? <OriginalAttachment client={client} doc={doc} original={original} forEmail={false}/> :
          <button type="button" onClick={() => setAttach(true)}>Get saved original</button>}
      </>}
      {draft && <>
        <div className={styles.recipients}><div><small>To</small><strong>{state.recipient}</strong></div><div><small>Cc</small><span>{state.cc}</span></div></div>
        <div className={sheet.draftPreview}>
          <strong>{draft.subject}</strong>
          <p>{draft.request}</p>
          {!attaching && <small>Includes a link to this BOL, valid until {new Date(state.expires).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}.</small>}
        </div>
        {attaching && <OriginalAttachment client={client} doc={doc} original={original}/>}
        <a className={styles.mail} href={draft.href} onClick={event => {
          if (!attaching && state.expires <= Date.now()) {event.preventDefault(); retry();}
        }}>Open in Mail</a>
        <small className={sheet.mailHint}>Send from your driver email account.</small>
        {!state.attachmentOnly && <button type="button" className={styles.switchMode} onClick={() => setAttach(!attach)}>
          {attach ? 'Use the BOL link' : 'Attach the original file instead'}
        </button>}
      </>}
    </div>
  </dialog>;
}
