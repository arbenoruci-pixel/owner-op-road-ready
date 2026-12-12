'use client';

import React,{useEffect,useRef,useState} from 'react';
import {brokerEmail} from './stopGuide.js';
import {loadStopBolFiles,reviewMailRequest,stopMailFiles} from './stopDocumentReview.js';
import {documentReviewMessage} from '../../supabase/functions/_shared/document-review-message.js';
import ArrivalPodShare from './ArrivalPodShare.jsx';
import css from './stopArrivalGuide.module.css';

const canSend = status => status === 'ready' || status === 'retry';
const waiting = status => ['unknown','draft_ready','review','sending','preparing'].includes(status);
const messages = {
  checking:'Checking the assigned broker and original…', accepted:'Outlook accepted submission; broker receipt is unconfirmed.',
  draft_ready:'Unsent Hotmail draft saved. Office must review and press Send in Outlook.',
  retry:'The message was not submitted. You can try again.',
  stale:'This document or broker changed. Close this email and refresh the load.',
  unavailable:'Narta email is unavailable for this document.',
  unknown:'Send status unavailable. Check again before sending another copy.',
  review:'Submission is uncertain. Check with dispatch before sending another copy.',
  sending:'This email is being processed.', preparing:'This email is being prepared.',
  attachment_limit:'Use your mail app for this attachment size.',
};

export function StopDocumentComposer({client,load,stop,label,files,onClose,onSubmitted}) {
  const dialog=useRef(null), lock=useRef(false), mounted=useRef(true);
  const [selected,setSelected]=useState(() => files.length === 1 ? [files[0].id] : []);
  const [status,setStatus]=useState('checking'), [sending,setSending]=useState(false), [version,setVersion]=useState(0);
  const accepted=useRef(onSubmitted); accepted.current=onSubmitted;
  const recipient=brokerEmail(load);
  const pickup=stop.kind === 'pickup', kind=pickup?'bol':'pod', title=kind.toUpperCase();
  const chosen=files.filter(x=>selected.includes(x.id));
  const chosenKey=JSON.stringify(chosen.map(x=>x.id));
  const args={client,loadId:load.id,stop,recipient,files:chosen};
  const {subject,body}=documentReviewMessage(kind,load.load_number || load.id,label);
  useEffect(()=>{
    mounted.current=true;
    const element=dialog.current; element.showModal();
    return ()=>{mounted.current=false;element.close();};
  },[]);
  useEffect(()=>{
    let current=true; setStatus('checking');
    if (recipient && chosen.length) {
      reviewMailRequest({...args,statusOnly:true}).then(state=>{
        if (!current) return;
        setStatus(state);
        if (state==='accepted') accepted.current?.();
      });
    }
    return ()=>{current=false;};
  },[client,load.id,stop.key,stop.kind,recipient,chosenKey,version]);
  async function send() {
    if (!canSend(status) || lock.current || !chosen.length) return;
    lock.current=true;setSending(true);
    try {
      const state=await reviewMailRequest({...args,statusOnly:false});
      if (mounted.current) {setStatus(state);if(state==='accepted') accepted.current?.();}
    } finally {lock.current=false;if(mounted.current)setSending(false);}
  }
  function select(id,checked){
    setStatus('checking');
    setSelected(previous=>pickup?[id]:checked?[...previous,id]:previous.filter(x=>x!==id));
  }
  const fallback=(['attachment_limit','unavailable'].includes(status) && recipient && chosen.length>0);
  return <dialog ref={dialog} className={css.mailDialog} aria-label={'Email '+title+' to broker'}
    data-operator-update-pending="true" onCancel={e=>{e.preventDefault();if(!lock.current)onClose();}}>
    <div className={css.sheetBody}>
      <header className={css.sheetHeading}><h3>Email {title} to broker</h3><button type="button" onClick={onClose} disabled={sending}>Close</button></header>
      <div className={css.sheetStop}><strong>{stop.place || label}</strong><span>{label} · Load #{load.load_number}</span></div>
      <div><small>From: nartaexpress@hotmail.com</small><p className={css.recipientAddress}>To: {recipient || 'Ask dispatch for the assigned broker email.'}</p></div>
      <fieldset className={css.podAttachments} disabled={sending}><legend>{files.length===1?'Attached original':'Choose original paperwork'}</legend>
        {files.map(file=><label key={file.id}>{files.length>1 && <input type={pickup?'radio':'checkbox'} name="mail-file" checked={selected.includes(file.id)}
          onChange={e=>select(file.id,e.target.checked)}/>}<span>{file.name}</span></label>)}
      </fieldset>
      <div className={css.draftPreview}><strong>{subject}</strong><p>{body}</p></div>
      {recipient && !!chosen.length && messages[status] && <small role="status">{messages[status]}</small>}
      {recipient && !!chosen.length && canSend(status) && <button type="button" className={css.mailAction} onClick={send} disabled={sending}>{sending?'Preparing…':'Prepare broker '+title+' email'}</button>}
      {status==='draft_ready'&&<a href="https://outlook.live.com/mail/0/drafts" target="_blank" rel="noopener noreferrer">Open Hotmail Drafts · office action required</a>}
      {recipient && !!chosen.length && waiting(status) && <button type="button" onClick={()=>setVersion(v=>v+1)}>Check send status</button>}
      {fallback && <ArrivalPodShare key={chosenKey} client={client} loadId={load.id} selected={chosen} fileKind={title} loadFiles={pickup?loadStopBolFiles:undefined}
        draft={{recipient,subject,body,href:'mailto:'+encodeURIComponent(recipient)+'?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body)}}/>}
    </div>
  </dialog>;
}

export default function StopBrokerUpdate({client,load,route,stop,label,onSubmitted,required=false}) {
  const [open,setOpen]=useState(false);
  const files=stopMailFiles(route,stop);
  const checkedKey=JSON.stringify(files.map(x=>x.id));
  if (!files.length) return null;
  const title=stop.kind==='pickup'?'BOL':'POD';
  return <><button type="button" data-primary-stop-action={required || undefined} aria-haspopup="dialog" onClick={()=>setOpen(true)}>Email {title} to broker</button>
    {open && <StopDocumentComposer key={checkedKey} client={client} load={load} stop={stop} label={label} files={files}
      onSubmitted={onSubmitted} onClose={()=>setOpen(false)}/>}</>;
}
