'use client';

import {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {pickupParts} from './pickupWizard.js';
import {bolMime,prepareWizardFiles} from './pickupBol.js';
import {base64Bytes} from './dotCache.js';
import ui from './pickupWizard.module.css';
import filesUI from './pickupWizardFiles.module.css';
import css from './demoDelivery.module.css';

const labels=['Arrival','Unload','POD','Send'];

async function samplePod(load,stop,office) {
  const {PDFDocument,StandardFonts,rgb}=await import('pdf-lib');
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([520,540]);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const blue=rgb(.1,.28,.55);
  page.drawText(office ? '[TEST]    /    DELIVERY '+stop.number+' OF 5' : 'DEMO ONLY   /   MYLOAD',{x:36,y:483,size:14,font:bold,color:blue});
  page.drawText('Proof of delivery',{x:36,y:421,size:30,font:bold});
  page.drawText('Load #'+String(load.load_number).replace(/[^ -~]/g,' ').slice(0,34),{x:36,y:369,size:18});
  page.drawText(String(stop.place || 'Demo receiver').replace(/[^ -~]/g,' ').slice(0,39),{x:36,y:309,size:18,font:bold});
  page.drawText('Received in good condition',{x:36,y:273,size:16});
  page.drawLine({start:{x:36,y:186},end:{x:475,y:186},thickness:1,color:blue});
  page.drawText('Demo receiver   /   Signed for practice',{x:36,y:199,size:15});
  page.drawText('Training document only. No actual delivery.',{x:36,y:52,size:13,color:blue});
  return new File([await pdf.save()],office ? 'Demo-POD-Delivery-'+stop.number+'.pdf' : 'Demo-POD.pdf',{type:'application/pdf'});
}

// The ordinary demo has no transport. Only a separate owner test can inject
// the office-only sender. The scanner always hands off its pages locally.
export default function DemoDelivery({load,stop,arrived,onArrive,onFiles,onComplete,sendPart,onBusy}) {
  const office=typeof sendPart==='function';
  const [sending,setSending]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const [sent,setSent]=useState(0);
  const delivery=useRef({busy:false,review:false,checkedIn:!!arrived,parts:0});
  const [step,setStep]=useState(arrived?2:1);
  const [confirm,setConfirm]=useState(false);
  const [files,setFiles]=useState([]);
  const [preview,setPreview]=useState(null);
  const [Scanner,setScanner]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const screen=useRef(null),camera=useRef(null),gallery=useRef(null);
  const complete=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);

  const parts=office ? pickupParts(files.map(({file})=>({byte_size:file.size,file}))) : [];
  const locked=uncertain || sent>0;
  async function send(event) {
    const state=delivery.current;
    const checkIn=event==='arrival';
    if (state.busy || state.review || complete.current || (checkIn ? state.checkedIn : !files.length)) return;
    if (office) {
      state.busy=true;setBusy(true);setError('');onBusy?.(true);
      try {
        const groups=checkIn ? [[]] : parts;
        for (let i=checkIn?0:state.parts;i<groups.length;i++) {
          setSending(groups.length>1 ? 'Sending '+(i+1)+' of '+groups.length+'…' : 'Sending…');
          let attachments;
          try {
            attachments=await Promise.all(groups[i].map(async({file})=>({
              kind:'pod',mime:bolMime(file),base64:base64Bytes(new Uint8Array(await file.arrayBuffer())),
            })));
          } catch {
            if (alive.current) setError('Could not read the POD. Check the file and retry.');
            return;
          }
          if (!alive.current) return;
          let result;
          try {
            result=await sendPart({event,stop:stop.number,part:i+1,parts:groups.length,files:attachments});
          } catch { /* An interrupted response may already have reached Outlook. */ }
          if (!alive.current) return;
          if (result?.status==='failed') {
            setError('Outlook did not accept this email. Try again.');
            return;
          }
          if (result?.status!=='accepted') {
            state.review=true;setUncertain(true);
            setError('Send status unknown. Check Narta’s Sent folder before starting another test.');
            return;
          }
          if (!checkIn) {state.parts=i+1;setSent(i+1);}
        }
      } finally {
        state.busy=false;
        if (alive.current) {setSending('');setBusy(false);onBusy?.(false);}
      }
    }
    if (checkIn) {
      state.checkedIn=true;onArrive();go(2);
    } else {
      complete.current=true;onComplete();
    }
  }

  function go(n) {
    setError('');setConfirm(false);setStep(n);
    requestAnimationFrame(()=>screen.current?.scrollIntoView({block:'start',behavior:'instant'}));
  }
  function update(next) {
    if (!alive.current) return;
    setFiles(next);onFiles?.(next.length);
  }
  async function attach(selection) {
    if (!office) {update([...files,...selection.map(file=>({file}))]);return;}
    setBusy(true);setError('');
    try {
      const additions=[];
      for (const original of selection) {
        const pages=await prepareWizardFiles(original);
        for (const file of pages) additions.push({file});
        if (!alive.current) return;
      }
      update([...files,...additions]);
    } catch {
      if (alive.current) setError('Could not prepare this selection. Check the photos or scan the pages again.');
    } finally {if (alive.current) setBusy(false);}
  }
  function choose(event) {
    const selection=Array.from(event.currentTarget.files || []);
    event.currentTarget.value='';
    const valid=selection.filter(f=>f.size && (f.type==='application/pdf' || f.type.startsWith('image/')));
    setError(selection.length===valid.length?'':'Choose a photo or PDF for each page.');
    if (office && valid.length!==selection.length) return;
    if (valid.length) void attach(valid);
  }
  async function prepare(sample) {
    setBusy(true);setError('');
    try {
      if (sample) update([...files,{file:await samplePod(load,stop,office),sample:true}]);
      else {
        const {default:component}=await import('roadready-pod-scanner');
        if (!component) throw Error();
        if (alive.current) setScanner(()=>component);
      }
    } catch {
      if (alive.current) setError(sample?'Could not prepare the sample. Try again.':'Could not open the scanner. Choose a photo instead.');
    } finally {if (alive.current) setBusy(false);}
  }
  const back=<button type="button" className={ui.back} disabled={busy||locked} onClick={()=>go(confirm?1:step-1)}>Back</button>;
  const next=(label,action,disabled=false)=><button type="button" className={ui.primary} disabled={busy||uncertain||disabled} onClick={action}>{sending||label}</button>;
  const list=files.length>0 && <div className={filesUI.saved} aria-label="Demo proof of delivery">
    <strong role="status">{files.length} {files.length===1?'file':'files'} attached</strong>
    {files.map(({file},i)=><div className={filesUI.row} key={i}>
      <button type="button" className={filesUI.preview} disabled={busy} onClick={()=>setPreview(file)}>
        <span>{file.name}</span>
      </button>
      {step===3 && <button type="button" className={filesUI.toggle} aria-label={'Remove '+file.name}
        disabled={busy} onClick={()=>update(files.filter((_,j)=>j!==i))}>Remove</button>}
    </div>)}
  </div>;

  return <section ref={screen} className={ui.wizard+' '+css.delivery} data-demo-delivery={step} aria-label="Demo delivery">
    <header><strong>Delivery{office && ' '+stop.number+' of 5'}</strong><small>Step {step} of 4</small></header>
    <nav className={ui.steps} aria-label="Delivery steps">
      {labels.map((label,i)=><button type="button" key={label} disabled={busy||locked||i+1>=step}
        aria-current={i+1===step?'step':undefined} data-done={i+1<step||undefined}
        onClick={()=>go(i+1)}><span aria-hidden="true">{i+1<step?'✓':i+1}</span>{label}</button>)}
    </nav>
    {step===1 && (arrived ? <>
      <h4>Check-in confirmed</h4>
      {next('Continue to unloading',()=>go(2))}
    </> : confirm ? <>
      <h4>Check in</h4><p>Have you checked in at {stop.place || 'the receiving office'}?</p>
      {office && <small className={css.office}>[TEST] Arrival email to nartaexpress@hotmail.com only.</small>}
      {error && <small className={ui.hint} role="alert">{error}</small>}
      <div className={ui.actions}>{back}{next(office?'Check in & email Narta':'Confirm check-in',()=>send('arrival'))}</div>
    </> : <>
      <h4>On the way</h4>
      <p>Report your arrival at the receiving gate.</p>
      {next('Arrive at receiver',()=>setConfirm(true))}
    </>)}
    {step===2 && <>
      <h4>Unloading in progress</h4>
      <p>Once the trailer is empty, collect the signed POD.</p>
      <div className={ui.actions}>{back}{next('Unloading done',()=>go(3))}</div>
    </>}
    {step===3 && <>
      <h4>Add signed POD</h4>
      <small>{office?'Use a sample or attach test pages for this delivery. You can review them before sending.':'Try a sample or add your own pages. Files stay in this demo.'}</small>
      <div className={filesUI.files}>
        {!files.some(row=>row.sample) && <button type="button" disabled={busy} className={filesUI.scan} onClick={()=>prepare(true)}>Use sample POD</button>}
        <button type="button" disabled={busy} onClick={()=>prepare(false)}>Scan POD</button>
        <div className={filesUI.bolSources}>
          <button type="button" disabled={busy} onClick={()=>camera.current.click()}>Take photo</button>
          <button type="button" disabled={busy} onClick={()=>gallery.current.click()}>Photos or files</button>
        </div>
        <input ref={camera} hidden type="file" aria-label="Take POD photo" accept="image/*" capture="environment" onChange={choose}/>
        <input ref={gallery} hidden type="file" aria-label="Choose POD files" multiple accept="image/*,application/pdf,.pdf" onChange={choose}/>
        {list}
      </div>
      {busy && <small role="status">Preparing…</small>}
      {error && <small className={ui.hint} role="alert">{error}</small>}
      <div className={ui.actions}>{back}{next('Review delivery',()=>go(4),!files.length)}</div>
    </>}
    {step===4 && <>
      <h4>Review delivery</h4>
      <dl className={ui.routing}>
        <dt>Load</dt><dd>#{load.load_number}</dd>
        {office ? <>
          <dt>Stop</dt><dd>[TEST] Delivery {stop.number} of 5</dd>
          <dt>To</dt><dd>nartaexpress@hotmail.com</dd>
        </> : <>
          <dt>To</dt><dd>{load.broker_name || 'Demo broker'}</dd>
          <dt>CC</dt><dd>Demo driver</dd>
        </>}
      </dl>
      <div className={filesUI.files}>{list}</div>
      {office ? <>
        <small className={css.office}>Test email to Narta only. {parts.length>1 && ('Files will go in '+parts.length+' numbered emails.')}</small>
        {sent>0 && <small role="status">{sent} of {parts.length} emails accepted.</small>}
        {error && <small className={ui.hint} role="alert">{error}</small>}
      </> : <small>Practice only. No email will be sent.</small>}
      <div className={ui.actions+' '+css.send}>{back}{next(office?(sent?'Send remaining':'Send test to Narta'):'Simulate send',()=>send('delivery'),!files.length)}</div>
    </>}
    {preview && <FiledOriginalPreview blob={preview} name={preview.name} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="pod" loadLabel={load.load_number+' · Demo only'}
      onCancel={()=>setScanner(null)}
      onChooseFile={()=>{flushSync(()=>setScanner(null));gallery.current?.click();}}
      onUpload={file=>{if (alive.current) {setScanner(null);return attach([file]);}}}/>}
  </section>;
}
