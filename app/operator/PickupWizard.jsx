'use client';

import React,{useEffect,useRef,useState} from 'react';
import {pickupOffice,pickupPacketMessage} from '../../supabase/functions/rr-pickup-packet/message.js';
import {pickupDraft,pickupFiles,pickupKinds,pickupMailStatus,pickupUploadRecipient,rememberPickup,selectedPacket,submitPickup,submitUploadedBols} from './pickupWizard.js';
import {stopArrivalTime} from './stopGuide.js';
import {loadOriginal} from './portalData.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import PickupWizardFiles from './PickupWizardFiles.jsx';
import ui from './pickupWizard.module.css';

const steps=['Loading','BOL','Photos','Send'];
const waiting=state=>['preparing','sending','review','unknown'].includes(state);
const sentLabel=source=>({manual:'Marked sent by driver',outlook:'Sent from Outlook',legacy:'BOL sent to broker','demo-office':'Test sent to Narta'})[source] || 'Sent to broker';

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

export default function PickupWizard({client,load,stop,label,office=false,onChanged,onReceipt,transportFile,onFilePicked,detentionCheckIn,demoSamples}) {
  const demo=client?.demoPickup===true;
  const testMail=demo && client.testMail===true;
  const progress=stop.terminalProgress || {};
  const key='rr:pickup:'+load.id+':'+stop.key+':'+(office?'office':'driver');
  const [initial]=useState(()=>demo?{step:2,exclude:[]}:pickupDraft(key));
  const [immediate,setImmediate]=useState({});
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
  const root=useRef(null),lock=useRef(false),mounted=useRef(true),check=useRef(0);
  const blocked=!!(busy || uploading || preview);
  const interacting=useRef(false);
  const loadingStep=step===1;
  const sent=mail.status==='accepted';
  const partial=!sent && mail.sentParts>0;
  const frozen=partial ? (mail.documentIds || []) : null;
  const packet=selectedPacket(docs,excluded,frozen);
  const required=!!stop.terminalRules?.sendDocument;
  const approval=!!(stop.terminalRules?.awaitBrokerOk || mail.awaitBrokerOk) && !cleared && !done;
  const canFinish=!office || reopened;
  const showRelease=approval && !office && (sent || skip);
  const canSend=['ready','retry'].includes(mail.status) && mail.recipient && mail.cc;
  const uploadContext={mail,load,stop,handled,done,office,demo};
  const uploadRecipient=pickupUploadRecipient(uploadContext);
  const showReceipt=sent && step===4;
  const checking=mail.status==='checking';
  const stale=waiting(mail.status);
  const reload=()=>setRefresh(n=>n+1);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;++check.current;};},[]);
  useEffect(()=>{
    if (loadingStep || summary) return;
    let current=true;
    setFileState('loading');
    (async()=>{
      try {
        const {data,error}=await client.rpc('rr_pickup_attachments',{p_load_id:load.id,p_stop_key:stop.key});
        if (error || !Array.isArray(data)) throw Error();
        if (current) {
          setDocs(prev=>pickupFiles(load.id,[...data,...prev]));
          setFileState('ready');
        }
      } catch { if (current) setFileState('error'); }
    })();
    return ()=>{current=false;};
  },[client,load.id,stop.key,refresh,summary,loadingStep]);
  useEffect(()=>{
    if (!handled && !done) return;
    const version=++check.current;
    setMail(previous=>previous.status==='accepted'?previous:{status:'checking'});
    pickupMailStatus(client,load.id,stop.key).then(result=>{
      if (!mounted.current || version!==check.current) return;
      setMail(prev=>prev.status==='accepted'?prev:result);
      if ((result.status==='accepted' || result.sentParts>0) && !done && !interacting.current && !reopened) setStep(4);
    });
    return ()=>{++check.current;};
  },[client,load.id,stop.key,handled,done,refresh]);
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
  async function act(name,run,finishingScan=false) {
    if (lock.current || busy || preview || (uploading && !finishingScan)) return;
    lock.current=true;setBusy(name);setError('');
    try { await run(); }
    catch (e) { if (mounted.current) setError(e.message || 'Refresh the pickup and try again.'); }
    finally { lock.current=false; if (mounted.current) setBusy(''); }
  }
  async function record(action) {
    if (office) throw Error('The assigned driver confirms this step.');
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
      const result=await submitPickup(client,load.id,stop.key,mail,packet.files,(part,parts)=>{
        if (mounted.current && parts>1) setBusy('Sending '+part+' of '+parts+'…');
      });
      if (!mounted.current) return;
      setMail(result);
      if (result.status==='accepted' && !approval && canFinish) await finish(result);
    });
  }
  async function emailUploadedBols(batch) {
    if (!uploadRecipient || step!==2 || !mounted.current) return;
    await act('Sending BOL…',async()=>{
      ++check.current;
      const ids=new Set(batch.map(d=>d.id));
      // If a retry is needed, keep the review limited to this upload.
      setExcluded(new Set(docs.filter(d=>!ids.has(d.id)).map(d=>d.id)));
      setUploading(false);setStep(4);setMail({status:'sending'});
      const result=await submitUploadedBols(client,uploadContext,batch,(part,parts)=>{
        if (mounted.current && parts>1) setBusy('Sending '+part+' of '+parts+'…');
      });
      if (mounted.current) setMail(result);
    },true);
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
  const showFiles=step===2 || step===3;
  const time=detentionCheckIn || progress.checkedInAt;
  return <section id={'rr-pickup-bol-'+load.id+'-'+stop.key} data-pickup-wizard={step}
    onClickCapture={()=>{interacting.current=true;}} onChangeCapture={()=>{interacting.current=true;}}
    data-operator-update-pending={blocked || !!confirm || undefined} className={ui.wizard} ref={root} tabIndex={-1} aria-label={label+' paperwork'}>
    {summary ? <>
      <strong className={ui.done}>✓ Pickup complete</strong>
      {sent ? <Receipt mail={mail} zone={stop.zone}/> : stale ? warning :
        <small>{checking?'Checking email…':docs.length ? docs.length+' files saved' : 'Pickup documents'}</small>}
      <button type="button" className={ui.secondary} onClick={()=>go(2)}>View pickup files</button>
    </> : <>
      <header><strong>{label}</strong><small>Step {step} of 4</small></header>
      <nav aria-label="Pickup steps" className={ui.steps}>
        {steps.map((name,i)=>{
          const n=i+1, past=n<step || (n===4 && sent);
          return <button type="button" key={name} aria-label={'Step '+n+' · '+name}
            aria-current={step===n?'step':undefined} data-done={past||undefined}
            disabled={blocked || step<=n} onClick={()=>go(n)}>
            <span aria-hidden="true">{past?'✓':n}</span>{name}
          </button>;
        })}
      </nav>
      {step===1 && <>
        <h4>{handled?'Loading done':'Loading in progress'}</h4>
        {time && <small>✓ Checked in · {stopArrivalTime(time,stop.zone)}</small>}
        {handled ? <>
          <p>Loaded · {stopArrivalTime(handled,stop.zone)}</p>
          {primary('Continue to BOL',()=>go(2))}
        </> : office ? <>
          <p>Waiting for the driver to confirm loading.</p>
          {primary('Add BOL',()=>go(2))}
        </> : <>
          <p>Tap when the freight is on the trailer.</p>
          {primary('Loading done',()=>act('Saving…',async()=>{
            const saved=await record('handled');
            if (!saved.terminalProgress?.handledAt) throw Error('Refresh to verify the loading time.');
            if (mounted.current) {go(2,!demo);onChanged?.();}
          }))}
        </>}
      </>}
      {showFiles && <>
        <h4>{step===2?'Add BOL':'Cargo & seal'}{step===3 && <small>Optional</small>}</h4>
        {reopened && <small>Adding paperwork · Original pickup times saved</small>}
        {fileState==='error' && <div role="alert" className={ui.warn}>Could not load saved files.<button type="button" onClick={reload}>Retry</button></div>}
        <PickupWizardFiles key={step} demoSamples={demo?demoSamples:undefined} kind={step===2?'bol':'photos'} load={load} stop={stop} office={office} docs={docs}
          launchScan={step===2 && launchScan} brokerRecipient={step===2 ? uploadRecipient : ''} onEmailBols={emailUploadedBols}
          onSaved={savedFile} onBusy={setUploading}
          transportFile={transportFile} onFilePicked={onFilePicked} disabled={!!busy}
          excluded={sent?new Set():excluded} onToggle={sent||partial||stale||(checking && !!handled)?null:toggle}/>
        {partial && <small>Sending has started. Only the files from your original review will go out.</small>}
        <div className={ui.actions}>{back()}
          {step===2 ? primary('Continue to photos',()=>go(3),fileState!=='ready' || (required && !packet.hasBol && !sent)) :
            primary(sent?'View receipt':'Review & send',()=>go(4),fileState!=='ready' || (!handled && !done))}
        </div>
        {office && !handled && !done && <small>Send opens after the driver confirms loading.</small>}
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
          {office && !done && <small>The driver completes the pickup.</small>}
          {canFinish && (!done || reopened) && primary('Finish pickup',()=>act('Saving…',()=>finish(mail)))}
          <button type="button" disabled={blocked} onClick={()=>go(2)}>View pickup files</button>
        </> : confirm==='skip' ? <>
          <h4>Finish without email?</h4><p>Files stay on this load. No email will be sent.</p>
          <div className={ui.actions}>{back()}{primary(approval?'Continue':'Finish pickup',()=>act('Saving…',()=>nextOrFinish()))}</div>
        </> : <>
          <h4>Review &amp; send</h4>
          {busy && mail.status==='sending' ? <small role="status">{busy}</small> : checking ? <small role="status">Checking addresses…</small> : canSend ? <Routing mail={mail} parts={packet.parts} demo={demo} testMail={testMail}/> : warning}
          {fileState==='error' ? <button type="button" onClick={reload}>Retry loading files</button> :
            fileState==='loading' ? <small>Checking files…</small> :
            <section className={ui.review} aria-label="Email attachments">
              <strong>{packet.files.length} selected · {packet.bytes<100000?Math.ceil(packet.bytes/1000)+' KB':(packet.bytes/1000000).toFixed(2)+' MB'}</strong>
              {partial ? <small className={ui.hint} role="status">{mail.sentParts} of {mail.parts} emails sent. Only the remaining parts will go out.</small>
                : packet.parts>1 && <small className={ui.multipart}>One tap sends all files in {packet.parts} numbered emails. Keep this screen open.</small>}
              <div className={ui.reviewRows}>{(partial?packet.files:docs).map(doc=><div key={doc.id}>
                <input type="checkbox" checked={partial || !excluded.has(doc.id)} disabled={blocked || stale || partial}
                  aria-label={'Include '+doc.file_name} onChange={()=>toggle(doc.id)}/>
                <button type="button" disabled={blocked} onClick={()=>previewFile(doc)}><b>{pickupKinds[doc.attachment_kind]}</b>{doc.file_name}</button>
              </div>)}</div>
              {packet.duplicates>0 && <small>Identical copies are sent once.</small>}
              {packet.issue && <small className={ui.hint}>{packet.issue}</small>}
            </section>}
          {mail.status==='retry' && <small role="alert">{mail.reason || (partial?'Ready to resume.':'Email was not sent. Review the files and retry.')}</small>}
          {demo && <small className={ui.hint}>{testMail?'[TEST] Only Narta receives this email and the selected files.':'Practice only. No email will be sent.'}</small>}
          <div className={ui.actions}>{back()}{canSend && primary(partial?'Send remaining':testMail?'Send test to Narta':'Send to broker',send,!!packet.issue || fileState!=='ready')}</div>
          {canFinish && !partial && !required && !stale && !checking && (!done || reopened) &&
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
    {error && <div className={ui.warn} role="alert">{error}</div>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
  </section>;
}
