'use client';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {pickupOffice,pickupPacketMessage} from '../../supabase/functions/rr-pickup-packet/message.js';
import {pickupDraft,pickupFiles,pickupKinds,pickupMailStatus,rememberPickup,selectedPacket,submitPickup} from './pickupWizard.js';
import {stopArrivalTime} from './stopGuide.js';
import {loadOriginal} from './portalData.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import PickupWizardFiles from './PickupWizardFiles.jsx';
import StopWizardSteps from './StopWizardSteps.jsx';
import ui from './pickupWizard.module.css';

const waiting=state=>['preparing','sending','review','unknown'].includes(state);
const sentLabel=source=>({manual:'Marked sent by driver',outlook:'Email submitted from Outlook',legacy:'BOL email submitted','demo-office':'Test submitted to Narta'})[source] || 'Email submitted to broker';

function Receipt({mail,zone}) {
  return <div role="status" className={ui.receipt}>
    <strong>✓ {sentLabel(mail.source)}</strong>
    {mail.recipient && <span>{mail.recipient}</span>}
    {['app','outlook'].includes(mail.source) && mail.cc && <span>CC · {mail.cc}</span>}
    <small>{[mail.sentAt && stopArrivalTime(mail.sentAt,zone),mail.count>0 && mail.count+(mail.count===1?' file':' files'),
      mail.parts>1 && mail.parts+' emails', ['app','outlook'].includes(mail.source) && 'Office copied'].filter(Boolean).join(' · ')}</small>
  </div>;
}

function Routing({mail,parts,demo,testMail}) {
  const part=(mail.sentParts||0)+1;
  const msg=pickupPacketMessage(mail.loadNumber,mail.awaitBrokerOk,part,parts);
  if (testMail) return <>
    <dl className={ui.routing}><dt>To</dt><dd>{pickupOffice}</dd></dl>
    <details className={ui.message}><summary>Preview email{parts>1 && ' '+part+' of '+parts} · Narta only</summary>
      <strong>[TEST] {msg.subject}</strong><p>MyLoad practice only. This is a test of Pickup 1. No action is required. Any attachments are for practice only.{'\n\n'}{msg.body}</p>
    </details>
  </>;
  return <>
    <dl className={ui.routing}>
      <dt>From</dt><dd>{demo?'Demo office':'Narta Express'}<small>{demo?'demo@example.test':pickupOffice}</small></dd>
      <dt>To</dt><dd>{mail.recipient}</dd>
      <dt>CC</dt><dd>{mail.cc}</dd>
    </dl>
    <details className={ui.message}><summary>Preview email{parts>1 && ' '+part+' of '+parts} · {demo?'Simulation only':'Office copy included'}</summary>
      <strong>{msg.subject}</strong><p>{msg.body}</p>
    </details>
  </>;
}

export default function PickupWizard({client,load,stop,label,office=false,onChanged,onReceipt,transportFile,onFilePicked,detentionCheckIn,demoSamples,refreshKey=0}) {
  const demo=client?.demoPickup===true;
  const testMail=demo && client.testMail===true;
  const progress=stop.terminalProgress || {};
  const key='rr:pickup:'+load.id+':'+stop.key+':'+(office?'office':'driver');
  const [initial]=useState(()=>demo?{step:2,exclude:[]}:pickupDraft(key));
  const [immediate,setImmediate]=useState({});
  const checkedIn=progress.checkedInAt || immediate.terminalProgress?.checkedInAt;
  const handled=progress.handledAt || immediate.terminalProgress?.handledAt;
  const cleared=progress.brokerOkAt || immediate.terminalProgress?.brokerOkAt;
  const done=Boolean(stop.doneAt || immediate.doneAt);
  const reopened=Boolean(stop.pickupReopened);
  const [step,setStep]=useState(()=>done && !reopened ? 4 : reopened ? 2 : handled ? initial.step : 1);
  const [summary,setSummary]=useState(done && !reopened);
  const [docs,setDocs]=useState([]);
  const [excluded,setExcluded]=useState(()=>new Set(initial.exclude));
  const [fileState,setFileState]=useState('loading');
  const [mail,setMail]=useState({status:'checking'});
  const [refresh,setRefresh]=useState(0);
  const [busy,setBusy]=useState('');
  const [uploading,setUploading]=useState(false);
  const [launchScan,setLaunchScan]=useState(false);
  const [confirm,setConfirm]=useState('');
  const [preview,setPreview]=useState(null);
  const [error,setError]=useState('');
  const [skip,setSkip]=useState(false);
  const [manualId,setManualId]=useState('');
  const root=useRef(null),lock=useRef(false),mounted=useRef(true),check=useRef(0),fileChanges=useRef(0);
  const blocked=!!(busy || uploading || preview);
  const refreshBlocked=useRef(false),pendingRefresh=useRef(false),parentRefresh=useRef(refreshKey);
  refreshBlocked.current=blocked || !!confirm;
  const interacting=useRef(false);
  const sent=mail.status==='accepted';
  const partial=!sent && mail.sentParts>0;
  const frozen=partial ? (mail.documentIds || []) : null;
  const packet=selectedPacket(docs,excluded,frozen);
  const receiptIds=Array.isArray(mail.documentIds)?new Set(mail.documentIds):null;
  const unsentExtras=sent && receiptIds ? packet.files.filter(doc=>!receiptIds.has(doc.id)) : [];
  const receiptComplete=sent && !unsentExtras.length;
  const required=!!stop.terminalRules?.sendDocument;
  const approval=!!(stop.terminalRules?.awaitBrokerOk || mail.awaitBrokerOk) && !cleared && !done;
  const canFinish=!office || reopened;
  const officeCompletion=office && !demo && !done && !reopened;
  const officeReady=officeCompletion && checkedIn && handled && receiptComplete && packet.hasBol && fileState==='ready' && !approval;
  const showRelease=approval && !office && (sent || skip);
  const canSend=['ready','retry'].includes(mail.status) && mail.recipient && mail.cc;
  const showReceipt=sent && step===4;
  const checking=mail.status==='checking';
  const stale=waiting(mail.status);
  const reload=useCallback(()=>{
    // Returning from the camera or receiving a dispatch update must not replace
    // an open scan, upload, preview or confirmation. Refresh once it is safe.
    if (refreshBlocked.current || lock.current || document.visibilityState==='hidden') {
      pendingRefresh.current=true;
      return;
    }
    pendingRefresh.current=false;
    setRefresh(n=>n+1);
  },[]);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;++check.current;};},[]);
  useEffect(()=>{
    if (parentRefresh.current===refreshKey) return;
    parentRefresh.current=refreshKey;
    reload();
  },[refreshKey,reload]);
  useEffect(()=>{
    if (!blocked && !confirm && pendingRefresh.current) reload();
  },[blocked,confirm,reload]);
  useEffect(()=>{
    if (demo) return;
    const resume=()=>{if (document.visibilityState!=='hidden') reload();};
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('online',resume);
    };
  },[demo,reload]);
  useEffect(()=>{
    const version=++check.current;
    if (refreshBlocked.current || lock.current) {pendingRefresh.current=true;return;}
    const fileVersion=fileChanges.current;
    setFileState('loading');
    if (handled || done) setMail(previous=>previous.status==='accepted'?previous:{status:'checking'});
    // Use one revision for both reads so a late file list cannot restore an old
    // selection while the driver is saving or sending a newer packet.
    Promise.all([
      Promise.resolve().then(()=>client.rpc('rr_pickup_attachments',{p_load_id:load.id,p_stop_key:stop.key})).catch(()=>({error:true})),
      handled || done ? pickupMailStatus(client,load.id,stop.key) : Promise.resolve(null),
    ]).then(([files,result])=>{
      if (!mounted.current || version!==check.current) return;
      if (refreshBlocked.current || lock.current) {pendingRefresh.current=true;return;}
      if (fileChanges.current!==fileVersion) {reload();return;}
      if (files?.error || !Array.isArray(files?.data)) setFileState('error');
      else {
        setDocs(prev=>pickupFiles(load.id,[...prev,...files.data]));
        setFileState('ready');
      }
      if (result) {
        // A failed check cannot erase an acknowledged send. A fresh accepted
        // receipt can include paperwork that dispatch submitted afterwards.
        setMail(prev=>prev.status==='accepted' && result.status!=='accepted'?prev:result);
        if (result.sentParts>0 && !done && !interacting.current && !reopened) setStep(4);
      }
    });
    return ()=>{++check.current;};
  },[client,load.id,stop.key,handled,done,refresh,reload]);
  useEffect(()=>{
    if (demo) return;
    if (summary) rememberPickup(key,null,excluded);
    else if (step>1) rememberPickup(key,step,excluded);
  },[key,step,summary,excluded,demo]);
  function go(n,scan=false) {
    if (blocked) return;
    setLaunchScan(scan);
    interacting.current=true;setError('');setConfirm('');setSkip(false);setSummary(false);setStep(n);
    requestAnimationFrame(()=>{
      if (!root.current) return;
      root.current.focus({preventScroll:true});
      root.current.scrollIntoView({block:'start',behavior:'instant'});
    });
  }
  function toggle(id) {
    setExcluded(prev=>{const next=new Set(prev); if (next.has(id)) next.delete(id);else next.add(id);return next;});
  }
  function savedFile(doc) {
    ++fileChanges.current;
    setDocs(prev=>pickupFiles(load.id,[...prev,doc]));
    // Re-adding a removed file can return the existing document ID.
    if (sent || partial || stale) return;
    setExcluded(prev=>{
      if (!prev.has(doc.id)) return prev;
      const next=new Set(prev);
      next.delete(doc.id);
      return next;
    });
  }
  async function changeCategory(doc,kind){
    if (kind===doc.attachment_kind || sent || partial || stale || checking) return;
    await act('Saving file type…',async()=>{
      const {data,error:failure}=await client.rpc('rr_pickup_attachment_reclassify',{
        p_load_id:load.id,p_stop_key:stop.key,p_document_id:doc.id,p_kind:kind,p_expected_kind:doc.attachment_kind,
      });
      if (failure || data?.id!==doc.id || data?.load_id!==load.id || data?.attachment_kind!==kind){
        reload();
        throw Error(failure?.message || 'Could not confirm the file type. Refresh the files and try again.');
      }
      savedFile(data);
    });
  }
  async function act(name,run,finishingScan=false) {
    if (lock.current || busy || preview || (uploading && !finishingScan)) return;
    lock.current=true;setBusy(name);setError('');
    try { await run(); }
    catch (e) { if (mounted.current) setError(e.message || 'Refresh the pickup and try again.'); }
    finally { lock.current=false; if (mounted.current) setBusy(''); }
  }
  async function record(action,officeConfirmed=false) {
    if (office && !(action==='complete' && officeConfirmed && confirm==='office-complete' && officeReady)) {
      throw Error('Confirm the driver has completed this pickup first.');
    }
    const {data,error}=await client.rpc('rr_driver_terminal_step',{p_load_id:load.id,p_stop_key:stop.key,p_action:action});
    if (error || data?.key!==stop.key || (action==='complete' && !data.doneAt)) {
      throw Error(error?.message || 'Could not verify this step. Refresh the pickup.');
    }
    if (mounted.current) {setImmediate(data);setConfirm('');}
    return data;
  }
  async function finish(receipt) {
    if (reopened) {
      const {data,error}=await client.rpc('rr_pickup_loading',{p_load_id:load.id,p_stop_key:stop.key,p_open:false});
      if (error || data!==true) throw Error('Files saved. Refresh to finish this pickup.');
    } else if (!done && !office) await record('complete');
    if (!mounted.current) return;
    setConfirm('');setSummary(true);setStep(4);
    if (!demo) rememberPickup(key,null,excluded);
    if (receipt?.status==='accepted') onReceipt?.(sentLabel(receipt.source));
    onChanged?.();
  }
  async function send() {
    if (!canSend || packet.issue || fileState!=='ready' || sent || step!==4) return;
    await act('Sending…',async()=>{
      ++check.current;
      pendingRefresh.current=true;
      const result=await submitPickup(client,load.id,stop.key,mail,packet.files,(part,parts)=>{
        if (mounted.current && parts>1) setBusy('Sending '+part+' of '+parts+'…');
      });
      if (!mounted.current) return;
      setMail(result);
      if (result.status==='accepted' && !approval && canFinish) await finish(result);
    });
  }
  function nextOrFinish(receipt) {
    if (approval) { setSkip(true);setConfirm(''); }
    else return finish(receipt);
  }
  function previewFile(doc) {
    void act('Opening…',async()=>{
      const blob=await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:doc.file_name});
    });
  }
  const primary=(text,click,disabled=false)=><button type="button" className={ui.primary} data-primary-stop-action=""
    disabled={blocked||disabled} onClick={click}>{busy || text}</button>;
  const back=(n=step-1)=><button type="button" className={ui.back} disabled={blocked} onClick={()=>confirm?setConfirm(''):go(n)}>Back</button>;
  const retry=<button type="button" disabled={blocked} onClick={reload}>Check send status</button>;
  const warning=<div className={ui.warn} role="status">
    {mail.status==='review' || mail.status==='unknown' ? (testMail ? 'Check Narta’s inbox. This test email may have been sent.' :
      'Check Sent in Outlook or check with dispatch before trying again.') :
      mail.status==='unavailable' ? mail.reason || 'Ask dispatch to verify the broker and driver.' : 'Checking email submission…'}
    {retry}
  </div>;
  const time=detentionCheckIn || progress.checkedInAt;
  const reviewFiles=<section className={ui.review} aria-label="Email attachments">
    <strong>{packet.files.length} selected · {packet.bytes<100000?Math.ceil(packet.bytes/1000)+' KB':(packet.bytes/1000000).toFixed(2)+' MB'}</strong>
    {partial ? <small className={ui.hint} role="status">{mail.sentParts} of {mail.parts} emails submitted. Only the remaining parts will go out.</small>
      : packet.parts>1 && <small className={ui.multipart}>One tap sends all files in {packet.parts} numbered emails. Keep this screen open.</small>}
    <div className={ui.reviewRows}>{(partial?packet.files:docs).map(doc=><div key={doc.id}>
      <input type="checkbox" checked={partial || !excluded.has(doc.id)} disabled={blocked || stale || partial || sent || step===4}
        aria-label={'Include '+doc.file_name} onChange={()=>toggle(doc.id)}/>
      <button type="button" disabled={blocked} onClick={()=>previewFile(doc)}><b>{pickupKinds[doc.attachment_kind]}</b>{doc.file_name}</button>
    </div>)}</div>
    {packet.duplicates>0 && <small>Identical copies are sent once.</small>}
    {packet.issue && <small className={ui.hint}>{packet.issue}</small>}
    {!packet.hasBol && <small className={ui.hint}>Already uploaded your BOL? Go to Files and set that file’s Type to BOL.</small>}
    {unsentExtras.length>0 && <small className={ui.hint} role="status">{unsentExtras.length} selected {unsentExtras.length===1?'file is':'files are'} outside the previous email receipt. The earlier email is unchanged. Ask dispatch to review these extra files.</small>}
  </section>;
  return <section id={'rr-pickup-bol-'+load.id+'-'+stop.key} data-pickup-wizard={step}
    onClickCapture={()=>{interacting.current=true;}} onChangeCapture={()=>{interacting.current=true;}}
    data-operator-update-pending={blocked || !!confirm || undefined} className={ui.wizard} ref={root} tabIndex={-1} aria-label={label+' paperwork'}>
    {summary ? <>
      <strong className={ui.done}>✓ Pickup complete</strong>
      {fileState==='ready' && (!packet.hasBol || !sent || unsentExtras.length>0) && <strong className={ui.hint}>Files / email incomplete</strong>}
      {sent ? <Receipt mail={mail} zone={stop.zone}/> : stale ? warning :
        <small>{checking?'Checking email…':docs.length ? docs.length+' files saved · Email not submitted' : 'No pickup files confirmed'}</small>}
      {!packet.hasBol && fileState==='ready' && <small>No file is labeled BOL. Review the saved files and correct the file type.</small>}
      {unsentExtras.length>0 && <small>{unsentExtras.length} saved files are outside the previous email receipt.</small>}
      <button type="button" className={ui.secondary} onClick={()=>go(2)}>Review pickup files &amp; email</button>
    </> : <>
      <StopWizardSteps label={label} step={step} blocked={blocked} onStep={go}/>
      {step===1 && <>
        <h4>{!checkedIn?'Check in':handled?'Loading done':'Loading in progress'}</h4>
        {stop.arrivedAt && <small>✓ Arrival saved · {stopArrivalTime(stop.arrivedAt,stop.zone)}</small>}
        {time && <small>✓ Checked in · {stopArrivalTime(time,stop.zone)}</small>}
        {handled ? <>
          <p>Loaded · {stopArrivalTime(handled,stop.zone)}</p>
          {primary('Continue to files',()=>go(2))}
        </> : office ? <>
          <p>Waiting for the driver to confirm loading.</p>
          {primary('Add pickup files',()=>go(2))}
        </> : !checkedIn ? <>
          <p>Confirm check-in with the shipping office before loading.</p>
          {primary('Confirm check-in',()=>act('Saving…',async()=>{
            const saved=await record('check_in');
            if (!saved.terminalProgress?.checkedInAt) throw Error('Refresh to verify the check-in time.');
            onChanged?.();
          }))}
        </> : <>
          <p>Tap when the freight is on the trailer.</p>
          {primary('Loading done',()=>act('Saving…',async()=>{
            const saved=await record('handled');
            if (!saved.terminalProgress?.handledAt) throw Error('Refresh to verify the loading time.');
            if (mounted.current) {go(2,!demo);onChanged?.();}
          }))}
        </>}
      </>}
      {step===2 && <>
        <h4>Add pickup files</h4>
        <p>Add your BOL, then cargo and seal photos. Every file must show as saved before review. Email is sent in step 4.</p>
        {reopened && <small>Adding paperwork · Original pickup times saved</small>}
        {fileState==='error' && <div role="alert" className={ui.warn}>Could not load saved files.<button type="button" onClick={reload}>Retry</button></div>}
        <PickupWizardFiles demoSamples={demo?demoSamples:undefined} kind="all" load={load} stop={stop} office={office} docs={docs}
          launchScan={launchScan}
          onSaved={savedFile} onBusy={setUploading}
          transportFile={transportFile} onFilePicked={onFilePicked} disabled={!!busy}
          onCategoryChange={!demo && !sent && !partial && !stale && !checking ? changeCategory : null}
          excluded={sent?new Set():excluded} onToggle={sent||partial||stale||(checking && !!handled)?null:toggle}/>
        {!packet.hasBol && fileState==='ready' && <small role="status" className={ui.hint}>BOL missing. Add it above, or change an uploaded file’s Type to BOL. Cargo and seal photos do not count as a BOL.</small>}
        {partial && <small>Sending has started. Only the files from your original review will go out.</small>}
        <div className={ui.actions}>{back()}
          {primary('Review pickup',()=>go(3),fileState!=='ready' || (!handled && !done))}
        </div>
        {office && !handled && !done && <small>Send opens after the driver confirms loading.</small>}
      </>}
      {step===3 && <>
        <h4>Review pickup</h4>
        <p>Check the BOL, cargo and seal files and the broker address. This step does not send email.</p>
        {canSend ? <Routing mail={mail} parts={packet.parts} demo={demo} testMail={testMail}/> : sent ? <Receipt mail={mail} zone={stop.zone}/> : checking ? <small role="status">Checking broker details…</small> : warning}
        {fileState==='ready' ? reviewFiles : <small role="status">Checking saved files…</small>}
        <div className={ui.actions}>{back()}{primary('Continue to finish',()=>go(4),fileState!=='ready' || !packet.hasBol)}</div>
      </>}
      {step===4 && <>
        {showReceipt && <Receipt mail={mail} zone={stop.zone}/>}
        {showRelease ? <>
          <h4>Wait for broker clearance</h4>
          {confirm==='release' ? <>
            <p>Did the broker clear you to leave {stop.place || 'this pickup'}?</p>
            <div className={ui.actions}>{back()}{primary('Yes, broker approved',()=>act('Saving…',async()=>{
              await record('broker_ok');await finish(mail);
            }))}</div>
          </> : <>
            <p>Wait for approval before leaving.</p>
            {primary('Broker gave OK',()=>setConfirm('release'))}
          </>}
        </> : sent ? <>
          {officeCompletion && (confirm==='office-complete' ? <>
            <h4>Confirm pickup for driver</h4>
            <p>Has the driver completed the pickup at {stop.place || 'this shipper'}? Confirm to mark the pickup complete and continue to delivery.</p>
            <div className={ui.actions}>{back()}{primary('Yes, finish pickup',()=>act('Saving…',async()=>{
              await record('complete',true);await finish(mail);
            }),!officeReady)}</div>
          </> : <>
            <small>Office confirmation · Confirm after the driver has completed this pickup.</small>
            {approval && <small>Waiting for the driver's broker-clearance confirmation.</small>}
            {fileState==='ready' && !packet.hasBol && <small>Review the saved BOL before confirming this pickup.</small>}
            {primary('Finish pickup',()=>setConfirm('office-complete'),!officeReady)}
          </>)}
          {unsentExtras.length>0 && <div className={ui.warn} role="status">The previous email does not include {unsentExtras.length} selected files. Ask dispatch to review these files. No additional email has been submitted.</div>}
          {canFinish && receiptComplete && (!done || reopened) && primary('Finish pickup',()=>act('Saving…',()=>finish(mail)),fileState!=='ready')}
          <button type="button" disabled={blocked} onClick={()=>go(2)}>Review pickup files &amp; email</button>
        </> : confirm==='skip' ? <>
          <h4>Finish without email?</h4><p>Files stay on this load. No email will be sent.</p>
          <div className={ui.actions}>{back()}{primary(approval?'Continue':'Finish pickup',()=>act('Saving…',()=>nextOrFinish()))}</div>
        </> : <>
          <h4>Finish pickup</h4>
          <p>Send the reviewed files to the broker. Pickup completion is confirmed after the email submission is acknowledged.</p>
          {busy && mail.status==='sending' ? <small role="status">{busy}</small> : checking ? <small role="status">Checking addresses…</small> : canSend ? <Routing mail={mail} parts={packet.parts} demo={demo} testMail={testMail}/> : warning}
          {fileState==='error' ? <button type="button" onClick={reload}>Retry loading files</button> :
            fileState==='loading' ? <small>Checking files…</small> :
            reviewFiles}
          {mail.status==='retry' && <small role="alert">{mail.reason || (partial?'Ready to resume.':'Email was not sent. Review the files and retry.')}</small>}
          {demo && <small className={ui.hint}>{testMail?'[TEST] Only Narta receives this email and the selected files.':'Practice only. No email will be sent.'}</small>}
          <div className={ui.actions}>{back()}{canSend && primary(partial?'Send remaining & finish':testMail?'Send test to Narta':office?'Send reviewed files':'Finish & send to broker',send,!!packet.issue || fileState!=='ready')}</div>
          {canFinish && packet.hasBol && !partial && !required && !stale && !checking && (!done || reopened) &&
            <button type="button" className={ui.link} disabled={blocked} onClick={()=>setConfirm('skip')}>Finish without email</button>}
          {!demo && !done && !office && !partial && !stale && !checking && packet.hasBol && <details className={ui.message}>
            <summary>Already emailed outside MyLoad?</summary>
            <label>Which BOL did you send?
              <select value={manualId} onChange={e=>setManualId(e.target.value)} disabled={blocked}>
                <option value="">Choose BOL</option>
                {packet.files.filter(d=>d.kind==='bol').map(d=><option key={d.id} value={d.id}>{d.file_name}</option>)}
              </select>
            </label>
            <button type="button" disabled={blocked||!packet.files.some(d=>d.id===manualId && d.kind==='bol')}
              onClick={()=>act('Saving…',async()=>{
                const result=await record('sent:'+manualId);
                if (!result.terminalProgress?.manuallySentAt) throw Error('Refresh to check the send record.');
                const external={status:'accepted',source:'manual',sentAt:result.terminalProgress.manuallySentAt};
                setMail(external);await nextOrFinish(external);
              })}>I sent this document</button>
          </details>}
        </>}
      </>}
    </>}
    {!demo && <button type="button" className={ui.link} disabled={blocked || !!confirm || fileState==='loading'} onClick={reload}>
      {fileState==='loading'?'Checking files & email…':'Refresh files & email'}
    </button>}
    {error && <div className={ui.warn} role="alert">{error}</div>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
  </section>;
}
