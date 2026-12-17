'use client';

import React, {useRef, useState} from 'react';
import {api, money} from './Step3Workspace.jsx';
import {usePortalClient} from './PortalSession.jsx';
import PayPdfViewer, {loadPayPdf} from './PayPdfViewer.jsx';
import css from './relayImport.module.css';

const date = value => new Date(value+'T00:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const kinds = {trip:'Trip',single:'Single',tonu:'TONU',block:'Block'};
const route = line => line.route?.replace(/\s*->\s*/g,' → ') || 'Route unavailable';
function Row({label,cents}) {
  return <div className={css.row}><span>{label}</span><b>{money(cents).replace(/^-/, '−')}</b></div>;
}

function Loads({model:m}) {
  const pairs = m.items.filter(i=>i.type==='trip' && i.loads.length===2);
  const otherTrips = m.items.filter(i=>i.type==='trip' && i.loads.length!==2);
  const sum = rows=>rows.reduce((n,item)=>n+item.grossCents,0);
  const line = (rows,caption)=>rows.length>0 && <Row label={rows.length+' '+caption} cents={sum(rows)}/>;
  return <>
    <div className={css.count}>
      <strong>{m.completedCount} completed loads</strong>
      {line(pairs,(pairs.length===1?'paired trip':'paired trips')+' · '+(pairs.length*2)+' loads')}
      {line(otherTrips,'other trips · '+otherTrips.reduce((n,i)=>n+i.loads.length,0)+' loads')}
      {line(m.items.filter(i=>i.type==='block'),'blocks · '+m.items.filter(i=>i.type==='block').reduce((n,i)=>n+i.loads.length,0)+' loads')}
      {line(m.items.filter(i=>i.type==='single'),m.singleCount===1?'single load':'single loads')}
      {line(m.items.filter(i=>i.type==='tonu'),'canceled (TONU)')}
    </div>
    <details className={css.loads}>
      <summary>Load breakdown · {m.completedCount}</summary>
      {(m.tripCount>0 || m.blockCount>0) && <small>Trip totals include the amounts on the load lines below. Amazon lists the base rate on the trip.</small>}
      {m.items.map(item=><article key={item.id}>
        <Row label={kinds[item.type]+' · '+item.id} cents={item.grossCents}/>
        <small>{date(item.date)} · {route(item)}</small>
        {item.type!=='tonu' && <small>Base {money(item.baseCents)} · Fuel {money(item.fuelCents)}{item.otherCents ? ' · Other '+money(item.otherCents) : ''}</small>}
        {item.loads.map(load=><div className={css.leg} key={load.id}>
          <strong>#{load.id}</strong> · {route(load)}
          <small>{date(load.date)} · Included amount {money(load.grossCents)}</small>
        </div>)}
      </article>)}
    </details>
    <div>
      <Row label="Base pay" cents={m.baseCents}/>
      <Row label="Fuel surcharge" cents={m.fuelCents}/>
      {m.tonuCents>0 && <Row label="TONU" cents={m.tonuCents}/>}
      {m.otherCents!==0 && <Row label="Other charges" cents={m.otherCents}/>}
      <div className={css.total}><Row label="Gross" cents={m.grossCents}/></div>
    </div>
  </>;
}

function request(client, operatorId, file, action, extra={}) {
  if (!file || file.size>3145728 || !/\.xlsx$/i.test(file.name)) throw Error('Choose an original Amazon Relay .xlsx file up to 3 MB.');
  return api(client,'imports/relay-week?'+new URLSearchParams({operatorId,action}),file,
    {'Content-Type':'application/octet-stream',...extra});
}

// Older reports already have the unmodified workbook attached. Open it only on demand.
export function SavedRelayLoads({operatorId,period}) {
  const client = usePortalClient();
  const [state,setState] = useState({});
  async function read() {
    setState({busy:true});
    try {
      const original = await loadPayPdf(client,operatorId,period.report.id);
      const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const task = pdfjs.getDocument({data:await original.arrayBuffer(),isEvalSupported:false});
      try {
        const files = Object.values(await (await task.promise).getAttachments() || {}).filter(f=>/\.xlsx$/i.test(f.filename));
        if (files.length!==1) throw Error();
        const model = await request(client,operatorId,new File([files[0].content],files[0].filename),'details',{'X-Relay-Report':period.report.id});
        if (model.invoiceId.toLowerCase()!==period.invoiceId || (period.periodEnd && period.periodEnd!==model.periodEnd) ||
          (period.grossCents!=null && period.grossCents!==model.grossCents)) throw Error();
        setState({model});
      } finally { await task.destroy(); }
    } catch { setState({error:true}); }
  }
  return <div className={css.box}>{state.model ? <Loads model={state.model}/> : <>
    <button type="button" className={css.secondary} disabled={state.busy} onClick={read}>{state.busy?'Reading report…':'Show Amazon loads'}</button>
    {state.error && <small role="alert">Could not verify the load list. Open the Amazon report below.</small>}
  </>}</div>;
}

export default function RelayImport({operator,onSaved,rows=[],openWeek}) {
  const client = usePortalClient();
  const input = useRef(null), lock = useRef(false), section = useRef(null);
  const [busy,setBusy] = useState(''), [error,setError] = useState('');
  const [file,setFile] = useState(null), [model,setModel] = useState(null);
  const [confirmed,setConfirmed] = useState(false), [recovery,setRecovery] = useState(false);
  const controls = useRef(null);
  const needsRecovery = model?.recoveryCents>0;
  function reset() { setFile(null);setModel(null);setError('');setConfirmed(false);setRecovery(false); }
  async function run(next,save=false) {
    if (!next || lock.current || (save && (!confirmed || (needsRecovery && !recovery)))) return;
    lock.current=true;
    if (!save) reset();
    setBusy(save?'Saving and verifying draft…':'Checking Amazon totals…');setError('');
    try {
      const result = await request(client,operator.id,next,save?'save':'preview',save ? {
        'X-Relay-Stamp':model.stamp,'X-Relay-Confirmed':'yes','X-Relay-Recovery':recovery?'yes':'no'
      } : {});
      if (save) {
        if (!['saved','existing'].includes(result.status) || !result.draftId || !result.reportId) throw Error('Save could not be verified. Reopen this report to check before retrying.');
        setModel({...model,...result});setFile(null);onSaved();
        section.current?.scrollIntoView({block:'start'});
      } else {
        setModel(result);setFile(next);
        if (result.status==='existing') onSaved();
        section.current?.scrollIntoView({block:'start'});
      }
    } catch (err) {
      setError(err.message || 'Could not verify this report. Try again.');
    } finally { lock.current=false;setBusy(''); }
  }
  const draft = model?.status==='preview';
  const savedRow = model?.reportId && rows.find(row=>row.periods?.some(period=>
    period.report.id===model.reportId && period.draft?.id===model.draftId));
  return <section ref={section} className={css.box} aria-label="Amazon Relay import">
    <input type="file" hidden ref={input} accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      aria-label="Amazon Relay workbook" onChange={event=>{const next=event.target.files?.[0];event.target.value='';run(next);}}/>
    <button type="button" disabled={!!busy} className={model?css.secondary:css.primary} onClick={()=>input.current.click()}>{model?'Choose another report':'Import Amazon'}</button>
    {!model && !busy && <small>Relay payment report (.xlsx) · Sunday to Saturday</small>}
    {busy && <strong role="status">{busy}</strong>}
    {model && <>
      {model.status==='saved' && <strong className={css.success} role="status">✓ Draft saved · {operator.driver_name}</strong>}
      {model.status==='existing' && <strong role="status">Already in {operator.driver_name}’s Pay · No duplicate created</strong>}
      {model.status==='review' && <strong role="alert">Save paused · {model.message || 'Check this week in Pay before importing again.'}</strong>}
      <header><strong>{date(model.periodStart)} – {date(model.periodEnd)}</strong>
        <small>{model.invoiceId}</small></header>
      {file && <small>Selected file · {file.name}</small>}
      {(model.status==='saved' || model.status==='existing') && <>
        <small>The driver can open the settlement and Amazon report now in Pay → Settlements.</small>
        {savedRow && openWeek && <button type="button" className={css.primary}
          onClick={()=>openWeek(savedRow)}>Open saved settlement</button>}
      </>}
      {model.draftId && <PayPdfViewer documentId={model.draftId} operatorId={operator.id} className={css.secondary} label="Open settlement PDF"/>}
      {model.reportId && <PayPdfViewer documentId={model.reportId} operatorId={operator.id} className={css.secondary} label="Open Amazon report" heading="Amazon report"/>}
      {model.status==='existing' && <small>Showing the selected file below. Open the saved statement above to compare.</small>}
      {(draft || model.status==='saved') && <>
        <div>
          <Row label="Gross" cents={model.grossCents}/>
          <Row label={'Carrier fee · '+model.feeBps/100+'%'} cents={-model.feeCents}/>
          <Row label="Insurance" cents={-model.insuranceCents}/>
          <Row label="ELD" cents={-model.eldCents}/>
          {model.recoveryOpeningCents>0 && <>
            <Row label="Duplicate payment recovery" cents={-model.recoveryCents}/>
            <small>Open {money(model.recoveryOpeningCents)} · Carry forward {money(model.recoveryRemainingCents)}</small>
            <small>Original invoice {model.recoveryInvoiceId}</small>
          </>}
          <div className={css.total}><Row label="Estimated net" cents={model.netCents}/></div>
          <small>Scheduled pay date · {date(model.payDate)}</small>
        </div>
        {draft && <div ref={controls} tabIndex={-1} style={{display:"grid",gap:12}}>
          <strong>Share in Pay · {operator.driver_name} · {money(model.netCents)} net</strong>
          <label><input type="checkbox" disabled={!!busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
            <span>I verified that every load and charge belongs to {operator.driver_name}.</span></label>
          {needsRecovery && <label><input type="checkbox" disabled={!!busy} checked={recovery} onChange={e=>setRecovery(e.target.checked)}/>
            <span>I verified the outstanding balance. No returned or voided payment needs credit.</span></label>}
          <small>{!confirmed || (needsRecovery && !recovery) ? 'Check the required boxes to enable saving. ' : ''}The driver can see the draft immediately in Pay. Saving sends no money or email.</small>
          {error && <p role="alert">{error}</p>}
          <button type="button" className={css.primary} disabled={!!busy || !confirmed || (needsRecovery && !recovery)}
            onClick={()=>run(file,true)}>{busy?'Saving…':'Save to driver Pay'}</button>
        </div>}
      </>}
      <Loads model={model}/>
      {draft && <button type="button" className={css.primary} disabled={!!busy} onClick={()=>{
          controls.current?.focus({preventScroll:true});
          controls.current?.scrollIntoView({block:'center'});
        }}>Review &amp; save to Pay</button>}
      <button type="button" disabled={!!busy} className={css.secondary} onClick={reset}>{draft?'Cancel':'Close'}</button>
    </>}
    {!draft && error && <p role="alert">{error}</p>}
  </section>;
}
