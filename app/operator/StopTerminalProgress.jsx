'use client';

import React, {useEffect,useRef,useState} from 'react';
import StopBrokerUpdate from './StopBrokerUpdate.jsx';
import {stopArrivalTime, stopGuideItems} from './stopGuide.js';
import css from './stopArrivalGuide.module.css';

export default function StopTerminalProgress({client,load,route,stop,label,synced,readOnly,onChanged,openPaperwork,canFile,detentionCheckIn}) {
  const [immediate,setImmediate]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [submitted,setSubmitted]=useState(false);
  const [verify,setVerify]=useState('');
  const [manualId,setManualId]=useState('');
  const lock=useRef(false);
  const pickup=stop.kind==='pickup';
  const docName=pickup?'BOL':'signed POD';
  const progress={...immediate?.terminalProgress,...Object.fromEntries(Object.entries(stop.terminalProgress||{}).filter(([,value])=>value))};
  const rules=stop.terminalRules||{};
  const docs=pickup ? (stop.bolFiles||[]) : (stop.pods||[]).filter(p=>!p.rejected);
  const docIds=JSON.stringify(docs.map(p=>p.id).sort());
  const [submittedDocIds,setSubmittedDocIds]=useState('');
  const sent=submitted && submittedDocIds===docIds || docs.some(d=>d.id===progress.manuallySentDocumentId);
  const manualDoc=docs.length===1 ? docs[0] : docs.find(doc=>doc.id===manualId);
  const requiresDoc=rules.sendDocument || (!pickup && canFile);
  const done=Boolean(stop.doneAt || immediate?.doneAt);
  const confirmed=key=>stopArrivalTime(progress[key],stop.zone);
  const activeStop={...stop,terminalProgress:progress};
  useEffect(()=>{
    let active=true;
    if (!progress.handledAt || docIds==='[]' || readOnly) return;
    const ids=new Set(JSON.parse(docIds));
    client.rpc('rr_driver_stop_mail_receipts',{p_load_id:load.id}).then(({data})=>{
      if (active && Array.isArray(data) && data.some(r=>r.stopKey===stop.key && r.status==='accepted' && ids.has(r.documentId))) {
        setSubmittedDocIds(docIds);setSubmitted(true);
      }
    }).catch(()=>{});
    return ()=>{active=false;};
  },[client,load.id,stop.key,progress.handledAt,docIds,readOnly]);
  async function record(action) {
    if (lock.current || readOnly || !synced) return;
    if (pickup && action==='complete' && document.getElementById('rr-pickup-bol-'+load.id+'-'+stop.key)?.querySelector('[data-operator-update-pending="true"]')) {
      setError('Save or remove your pickup photos before finishing.');
      openPaperwork?.();
      return;
    }
    lock.current=true;setBusy(true);setError('');
    try {
      const {data,error:failure}=await client.rpc('rr_driver_terminal_step',{p_load_id:load.id,p_stop_key:stop.key,p_action:action});
      if (failure || !data || data.key!==stop.key || (action==='handled' && !data.terminalProgress?.handledAt) ||
        (action==='complete' && !data.doneAt)) throw Error(failure?.message || 'Refresh this stop and try again.');
      setImmediate(data);setVerify('');
      onChanged?.(action==='complete' && !pickup && (!sent || docs.length>1) ? 'review-pod' : undefined);
      if (action==='handled' && canFile && (pickup || !docs.length)) openPaperwork?.({scan:!pickup});
    } catch (e) {setError(e.message||'This step could not be saved. Try again.');}
    finally {setBusy(false);lock.current=false;}
  }
  const checkInstruction=stopGuideItems(load,stop).find(i=>/\b(check[ -]?in|shipping office|receiving office|guard (?:shack|gate))\b/i.test(i.body));
  let title,description,action,run;
  if (!progress.checkedInAt) {
    title='Check in';description=checkInstruction?.body || ('Check in with '+(pickup?'shipping':'receiving')+' at this stop.');
    action='Confirm check-in';run=()=>record('check_in');
  } else if (!progress.handledAt) {
    title=pickup?'Loading':'Unloading';description=pickup?'Confirm when the freight is loaded.':'Confirm when the freight is unloaded.';
    action=pickup?'Confirm loaded':'Confirm unloaded';run=()=>record('handled');
  } else if (requiresDoc && !docs.length) {
    title='File '+docName;description=canFile?'Scan or choose the original paperwork for '+label.toLowerCase()+'.':'Contact dispatch to file the required paperwork for this stop.';
    if (canFile) { action='Add '+docName;run=openPaperwork; }
  } else if (rules.sendDocument && !sent) {
    title='Send '+docName+' to the broker';description='Review the recipient and the attached stop document before sending.';
  } else if (rules.awaitBrokerOk && !progress.brokerOkAt) {
    title='Wait for broker clearance';description='Confirm only after the broker has given you the OK to leave.';
    action='Broker gave OK';run=()=>setVerify('broker_ok');
  } else {
    title=pickup?'Ready to leave pickup':'Ready to finish delivery';description=pickup && canFile?'Add BOL pages, seal or cargo photos below. Finish when you’re ready.':'Confirm when you have finished this stop.';
    action='Complete '+label.toLowerCase();run=()=>record('complete');
  }
  const stopName=stop.place||label;
  return <section className={css.terminal} aria-label={label+' progress'}>
    {progress.checkedInAt && <div className={css.stepReceipt}><span aria-hidden="true">✓</span> {detentionCheckIn && !progress.handledAt?'Checked in':'Check-in confirmed'} <time>{stopArrivalTime(detentionCheckIn && !progress.handledAt ? detentionCheckIn : progress.checkedInAt,stop.zone)}</time></div>}
    {progress.handledAt && <div className={css.stepReceipt}><span aria-hidden="true">✓</span> {pickup?'Loaded':'Unloaded'} <time>{confirmed('handledAt')}</time></div>}
    {docs.length>0 && <div className={css.stepReceipt}><span aria-hidden="true">✓</span> {docName} filed</div>}
    {sent && <div className={css.stepReceipt}><span aria-hidden="true">✓</span> {submitted?'Broker email submitted':'Document sent · driver confirmed'}</div>}
    {progress.brokerOkAt && <div className={css.stepReceipt}><span aria-hidden="true">✓</span> Broker OK confirmed <time>{confirmed('brokerOkAt')}</time></div>}
    {!done && <div className={css.terminalAction} aria-live="polite">
      <small>{pickup?'At pickup':'At delivery'}</small><h4>{title}</h4><p>{description}</p>
      {verify==='broker_ok' ? <>
        <strong>Has the broker cleared you to leave {stopName}?</strong>
        <div className={css.actions}><button type="button" onClick={()=>setVerify('')}>Back</button>
          <button type="button" data-primary-stop-action="" disabled={busy||readOnly} onClick={()=>record('broker_ok')}>Yes, broker approved</button></div>
      </> : action && <button type="button" data-primary-stop-action="" disabled={busy||(readOnly && !(pickup && run===openPaperwork))||!synced} onClick={run}>{busy?'Saving…':action}</button>}
      {!synced && <small role="status">Waiting for arrival to sync…</small>}
    </div>}
    {progress.handledAt && docs.length>0 && !readOnly && !stop.pickupReopened && <StopBrokerUpdate client={client} load={load} route={route} stop={activeStop} label={label}
      required={rules.sendDocument && !sent} onSubmitted={()=>{setSubmittedDocIds(docIds);setSubmitted(true);}}/>}
    {!done && rules.sendDocument && !sent && docs.length>0 && !readOnly && <details className={css.manualSent}>
      <summary>Already sent this outside MyLoad?</summary>
      {docs.length>1 && <label>Document you sent<select value={manualId} onChange={e=>setManualId(e.target.value)}>
        <option value="">Choose original</option>{docs.map(d=><option key={d.id} value={d.id}>{d.name || docName}</option>)}</select></label>}
      <p>Confirm that you sent {manualDoc?.name || 'the selected document'} to the assigned broker.</p>
      <button type="button" disabled={busy||!synced||!manualDoc} onClick={()=>record('sent:'+manualDoc.id)}>I sent this document</button>
    </details>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
