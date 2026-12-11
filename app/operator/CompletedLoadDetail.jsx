'use client';
import {queuedStopMail} from './operatorWorkflowDocuments.js';

import React, {useEffect, useRef, useState} from 'react';
import PodDeliveryOutcomes from './PodDeliveryOutcomes.jsx';
import {formatDay} from './financials.js';
import {usePortalClient} from './PortalSession.jsx';
import {stopArrivalTime} from './stopGuide.js';
import {stopPresentation} from './stopPresentation.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {completedStopEvents, completedStopFiles, loadCompletedOriginal} from './completedStopHistory.js';
import {completedPODs} from './completedDownloads.js';
import {CompletedFileDownload,CompletedPODDownload} from './CompletedDownloads.jsx';
import css from './completedLoadDetail.module.css';

function HistoryFile({file,loadId,driverPreview,label}) {
  const client = usePortalClient();
  const opener = useRef(null);
  const lock = useRef(false);
  const [preview,setPreview] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function open() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const original=await loadCompletedOriginal(client,loadId,file,driverPreview);
      if (opener.current) setPreview(original);
    } catch {
      if (opener.current) setError('Could not open this original. Check your connection or access and try again.');
    } finally {
      lock.current = false;
      if (opener.current) setBusy(false);
    }
  }
  return <div className={css.file}>
    <button className={css.original} type="button" ref={opener} disabled={busy} aria-haspopup="dialog" onClick={open}>
      <span>{busy ? 'Opening…' : 'View ' + file.kind.toUpperCase()}</span>
      <small>{label} · {file.name}{file.rejected ? ' · Needs correction' : ''}</small>
    </button>
    <CompletedFileDownload {...{client,loadId,file,driverPreview}}/>
    {error && <p role="alert">{error}</p>}
    {preview && <FiledOriginalPreview {...preview} close={()=>{
      setPreview(null); requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));
    }}/>}
  </div>;
}

function StopHistory({client,refreshMail,driverPreview,load,stops,stop,documents,files,mail,expanded,select,renderIssue,renderTools}) {
  const type = stop.kind === 'pickup' ? 'Pickup' : 'Delivery';
  const kind = stop.kind === 'pickup' ? 'BOL' : 'POD';
  const pendingMail=queuedStopMail(client,load.id,stop.key,stop.kind);
  const place = stopPresentation(load,stop,stops);
  const events = completedStopEvents(stop,files,mail.receipts);
  const zone = stop.zone || load[stop.kind+'_timezone'];
  const timedAttachment = events.some(event => event.label === kind+' saved');
  const singleLegacyPod = kind === 'POD' && stops.filter(s=>s.kind==='delivery').length === 1 && load.pod_received_at;
  const issueActions = renderIssue?.(stop);
  const otherActions = !issueActions && renderTools?.(stop);
  return <details className={css.stop} open={expanded} onToggle={event=>{
    if (event.target === event.currentTarget && event.currentTarget.open && !expanded) select(stop.key);
  }}>
    <summary onClick={e=>{e.preventDefault();select(expanded ? null : stop.key);}}>
      <span className={css.stopHeader}><span className={css.kind}>{type} {stop.number}</span><strong>{place.place || place.address || stop.address || type}</strong>
        <small>{stop.arrivedAt && 'Arrived '+stopArrivalTime(stop.arrivedAt,zone)}
          {stop.arrivedAt && stop.doneAt && ' · '}
          {stop.doneAt && 'Completed '+stopArrivalTime(stop.doneAt,zone)}</small>
      </span><span aria-hidden="true" className={css.chevron}>⌄</span>
    </summary>
    <div className={css.body}>
      {place.place && place.address && <p>{place.address}</p>}
      {events.length > 0 ? <ol className={css.timeline} aria-label={type+' activity'}>
        {events.map((event,index)=><li key={event.at+'-'+index}>
          <div><strong>{event.label}</strong>{event.detail && <small>{event.detail}</small>}</div>
          <time dateTime={event.at}>{stopArrivalTime(event.at,zone)}</time>
        </li>)}
      </ol> : <p className={css.pending}>No recorded stop times.</p>}
      {singleLegacyPod && !timedAttachment && <p>POD received · {stopArrivalTime(singleLegacyPod,zone)}</p>}
      {files.map(file=>{
        const submitted=mail.receipts?.some(receipt=>receipt.stopKey===stop.key && [file.id,file.serverId].includes(receipt.documentId) &&
          receipt.kind===file.kind && receipt.status==='accepted' && Number.isFinite(Date.parse(receipt.at)));
        const reported=Boolean(stop.terminalProgress?.manuallySentDocumentId)&&[file.id,file.serverId].includes(stop.terminalProgress?.manuallySentDocumentId) && Boolean(stop.terminalProgress?.manuallySentAt);
        const missingSend=mail.receipts && !submitted && !reported && !pendingMail;
        return (!file.original || missingSend) && <div key={file.id} className={css.pending}>
          {!file.original && <p>{file.name} · Original unavailable</p>}
          {missingSend && <p>{file.name} · Broker email submission needs verification</p>}
        </div>;
      })}
      {!files.length && <p className={css.pending}>{documents == null ? 'Originals unavailable' : singleLegacyPod ? 'POD original unavailable' : 'No '+kind+' on file for this stop'}</p>}
      {pendingMail&&<p className={css.pending}>Reviewed email saved · submission updates automatically.</p>}
      {files.length>0 && !pendingMail && mail.receipts===null && <p className={css.pending}>{mail.failed ? 'Broker email status unavailable' : 'Checking broker email status…'}</p>}
      {!stop.terminalProgress?.brokerOkAt && <p className={css.pending}>Broker OK · No confirmation recorded</p>}
      {expanded && stop.kind==='delivery' && files.length>0 && <PodDeliveryOutcomes client={client} loadId={load.id} stopKey={stop.key} onChanged={refreshMail} driverPreview={driverPreview}/>}
      {issueActions || (otherActions && <details><summary>Stop paperwork and contact</summary>{otherActions}</details>)}
    </div>
  </details>;
}

export default function CompletedLoadDetail({load,stops,documents,pods=[],finishedAt,routeTitle,driverPreview=false,initialStopKey,renderIssue,renderTools}) {
  const client=usePortalClient();
  const [selection,choose]=useState(null);
  const [revision,setRevision]=useState(0);
  const [receiptResult,setReceiptResult]=useState(null);
  useEffect(()=>{
    let active=true;
    async function read() {
      try {
        const {data,error}=await client.rpc('rr_driver_stop_mail_receipts',{p_load_id:load.id});
        if (error || !Array.isArray(data)) throw Error();
        if (active) setReceiptResult({id:load.id,receipts:data,failed:false});
      } catch {
        if (active) setReceiptResult({id:load.id,receipts:null,failed:true});
      }
    }
    void read();
    const unsubscribe=client.operatorLocalFirst?.subscribe(read);
    return ()=>{active=false;unsubscribe?.();};
  },[client,load.id,revision]);
  if (!stops?.length) return null;
  const mail=receiptResult?.id===load.id ? receiptResult : {receipts:null,failed:false};
  const selected=selection?.id===load.id ? selection.key : (stops.some(stop=>stop.key===initialStopKey) ? initialStopKey : stops.at(-1).key);
  const last=stops.at(-1);
  const finished=Number.isFinite(finishedAt) ? stopArrivalTime(new Date(finishedAt).toISOString(),last.zone || load[last.kind+'_timezone'])
    : load.actual_delivery_date ? formatDay(load.actual_delivery_date) : '';
  const stopFiles=stops.map(stop=>completedStopFiles(load,stops,stop,documents,pods));
  const allPODs=completedPODs(load,stops,stopFiles,documents);
  const shortcuts=stops.flatMap((stop,i)=>stopFiles[i].filter(file=>file.original).map(file=>({
    file,label:(stop.kind==='pickup'?'Pickup ':'Delivery ')+stop.number
  })));
  const attributed=new Set(stopFiles.flat().flatMap(file=>[file.id,file.serverId].filter(Boolean)));
  for (const doc of documents || []) {
    if (doc.load_id===load.id && doc.is_ready && ['bol','pod'].includes(doc.kind) && !attributed.has(doc.id)) {
      shortcuts.push({file:{id:doc.id,kind:doc.kind,name:doc.file_name,original:true},label:'Load document · Stop unassigned'});
    }
  }
  return <section className={css.history} aria-label="Completed load details">
    <header><span className={css.completed}>✓ Completed load</span>
      <h3>{routeTitle || 'Load details'}</h3>
      <p>{[load.load_number && 'Load #'+load.load_number,load.broker_name].filter(Boolean).join(' · ')}</p>
      {finished && <p>Completed {finished}</p>}
    </header>
    {shortcuts.length>0 && <div className={css.files} aria-label="Load documents">
      {shortcuts.map(({file,label})=><HistoryFile key={load.id+'-'+driverPreview+'-'+label+'-'+file.id} file={file} label={label} loadId={load.id} driverPreview={driverPreview}/>)}
    </div>}
    {allPODs.length>1&&<CompletedPODDownload key={load.id+'-'+driverPreview+'-'+allPODs.map(entry=>entry.file.id+':'+entry.file.original).join(',')}
      client={client} load={load} entries={allPODs} driverPreview={driverPreview} available={Array.isArray(documents)}/>}
    {stops.map((stop,i)=><StopHistory client={client} driverPreview={driverPreview} refreshMail={()=>setRevision(n=>n+1)} key={stop.key} files={stopFiles[i]} {...{load,stops,stop,documents,mail,renderIssue,renderTools}}
      expanded={stop.key===selected} select={key=>choose({id:load.id,key})}/>)}
  </section>;
}
