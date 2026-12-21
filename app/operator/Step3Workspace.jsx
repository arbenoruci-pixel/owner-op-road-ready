'use client';
import {DispatchWarnings,DeliveryReceipt} from './StopSyncAlerts.jsx';
import {completedPaperwork} from './stopSync.js';
import React,{useEffect,useState,useRef} from 'react';
import dynamic from 'next/dynamic';
import {flushSync} from 'react-dom';
import {trackPodUpload} from './operatorUpdate.js';
import {confirmedPodMessage, podUploadMessage, sendReservedPod, uploadAssignedPod, withPodUploadDeadline} from './podUpload.js';
import PilotRateconReview, {PdfDialog} from './PilotRateconReview.jsx';
import {currentRateConPdf} from './driverRateCon.js';
import {PortalSession,usePortalClient} from './PortalSession.jsx';
import {allRows,rows,loadSavedOriginal,appointment,loadFields,driverSharedDocuments} from './portalData.js';
import {currentWeek,moveDay,formatDay,weekStart,chicagoDay} from './financials.js';
import StopArrivalGuide from './StopArrivalGuide.jsx';
import BrokerCall from './BrokerCall.jsx';
import BrokerEmail from './BrokerEmail.jsx';
import {DeliveryPicker,StartLoadDialog,openStopPaperwork} from './StopToolDialogs.jsx';
import PickupBol from './PickupBol.jsx';
import PickupWizard from './PickupWizard.jsx';
import PickupPoStatus from './PickupPoStatus.jsx';
import DeliveryWizard from './DeliveryWizard.jsx';
import LoadSupplements from './LoadSupplements.jsx';
import ProductReturn from './ProductReturn.jsx';
import {stopStillOpen} from './stopGuide.js';
import {expectedArrivalStop} from './operatorWorkflowArrivals.js';
import {isFiledPod} from './stopGuide.js';
import {driverLoadProgress} from './driverLoadProgress.js';
import {EmptyFromProvider} from './EmptyFrom.jsx';
import {previousDeliveries} from './tripMileage.js';
import {driverItinerary,stopActivity} from './driverItinerary.js';
import {stopPresentation} from './stopPresentation.js';
import {PendingArrivalProvider, PendingArrivalStatus, useArrivalSnapshot} from './PendingStopArrivals.jsx';
import {InboxRefresh} from './CompanyInbox.jsx';
import {isTestLoad,isRetiredTestLoad} from './loadIdentity.js';
import {canOpenFreightInvoice} from './officeInvoices.js';
import inboxStyle from './companyInbox.module.css';
import DriverLoadAlerts, {DriverPhoneAlertSettings} from './DriverLoadAlerts.jsx';
import {detentionFromUrl} from './loadAlerts.js';
import DriverNotices from './DriverNotices.jsx';
import DriverBrokerRequirements from './DriverBrokerRequirements.jsx';
import DriverPassword from './DriverPassword.jsx';
import LoadCard,{trainingCardLoadId} from './TrainingLoadCard.jsx';
import {StopDocumentComposer} from './StopBrokerUpdate.jsx';
import {deliveryRecipient,emailUploadedPod,pendingDeliveryFiles,podEmailMessage} from './deliveryPodMail.js';
import RateconDriverTest from './RateconDriverTest.jsx';
import DotOffline from './Step3Dot.jsx';
import {readDeadline,requireOperatorConnection} from './operatorRead.js';
import {OperatorOfflineContext,useSaveOfflineSnapshot} from './OperatorOfflineContext.jsx';
import {bindOperatorOfflineScope,unbindOperatorOfflineScope} from './operatorOfflineData.js';
import css from './step3.module.css';
import {warmOperatorReads} from './operatorWarmReads.js';
function ExistingDotOffline(props){const client=usePortalClient();return <PortalSession.Provider value={client.networkClient||client}><DotOffline {...props}/></PortalSession.Provider>;}
const loadingView=()=> <p role="status">Opening…</p>;
const DriverPay=dynamic(()=>import('./DriverPay.jsx'),{loading:loadingView});
const OwnPay=dynamic(()=>import('./OwnPay.jsx'),{loading:loadingView});
const LegacyHistory=dynamic(()=>import('./LegacyHistory.jsx'),{loading:loadingView});
const CarrierControl=dynamic(()=>import('./Step3Carrier.jsx'),{loading:loadingView});
const CarrierPodInvoiceInbox=dynamic(()=>import('./PodInvoiceDrafts.jsx'),{loading:loadingView});
const TruckTools=dynamic(()=>import('./Step3Truck.jsx'),{loading:loadingView});
const OperatorWallet=dynamic(()=>import('./OperatorWallet.jsx'),{loading:loadingView});
export const money=v=>{
 if(v==null)return 'Pending';
 const s=typeof v==='number'&&Number.isSafeInteger(v)?String(v):typeof v==='string'&&/^-?\d+(?:\.0+)?$/.test(v)?v.split('.')[0]:null;
 if(s===null)return 'Unavailable';
 const n=BigInt(s),a=n<0n?-n:n,whole=(a/100n).toLocaleString('en-US');
 return (n<0n?'-':'')+'$'+whole+'.'+String(a%100n).padStart(2,'0');
};
export const docFields='id,load_id,kind,file_name,storage_path,storage_backend,byte_size,mime_type,chunk_count,is_ready,sha256,revision,is_current';
export async function rpc(client,name,args={}){if(!client.operatorLocalFirst)requireOperatorConnection();const {data,error}=await client.rpc(name,args);if(error)throw Error(error.message||'Request rejected');return data;}
export async function api(client,path,body,headers={},options={}){
 requireOperatorConnection();
 const {data,error}=await client.auth.getSession();const token=data?.session?.access_token;if(error||!token)throw Error('Sign in again');
 const binary=body instanceof Blob||body instanceof ArrayBuffer;
 const wireBody=body===undefined||binary?body:JSON.stringify(body);
 const keepalive=path==='finish-packet'&&typeof wireBody==='string'&&new TextEncoder().encode(wireBody).byteLength<=16384;
 const response=await fetch('/api/operator/'+path,{...(keepalive?{keepalive:true}:{}),method:body===undefined?'GET':'POST',cache:'no-store',...(options.signal?{signal:options.signal}:{}),headers:{Authorization:'Bearer '+token,...(body===undefined||binary?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:wireBody})});
 const result=await response.json();if(!response.ok)throw Error(result.error||'Request rejected');return result;
}
export function useRead(reader,deps,{keepWhileRefreshing=false,enabled=true,offlineKey=null,timeoutMs}={}){
 const client=usePortalClient(),[localRevision,setLocalRevision]=useState(0);
 useEffect(()=>client?.operatorLocalFirst?.subscribe(()=>setLocalRevision(n=>n+1)),[client]);
 const [state,setState]=useState({value:null,error:''});
 useEffect(()=>{let active=true;if(!enabled)return()=>{active=false;};if(!keepWhileRefreshing)setState({value:null,error:''});
   readDeadline(Promise.resolve().then(reader),timeoutMs).then(value=>{if(active)setState({value,error:''})},e=>{if(active)setState(previous=>({value:keepWhileRefreshing?previous.value:null,error:e.message||'Could not load records'}))});return()=>{active=false}},[...deps,enabled,localRevision,timeoutMs]);
 useSaveOfflineSnapshot(offlineKey,state.value,{enabled:enabled&&!state.error});
 return state;
}
export function ReadState({state,children}){return <>{state.error&&<p role="alert">{state.error}</p>}{state.value===null?(!state.error&&<p role="status">Loading…</p>):children(state.value)}</>}
export function Action({children,run,done,className,disabled=false}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');const lock=useRef(false);
 return <div className={css.action}><button className={className||css.primary} type="button" disabled={busy||disabled} onClick={async()=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');setMessage('');try{await run();setMessage('Saved');done?.()}catch(e){setError(e.message||'Review required')}finally{lock.current=false;setBusy(false)}}}>{busy?'Working…':children}</button>{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</div>;
}
export function OriginalLink({id,document:localDocument,operatorId,wallet=false,driverPreview=false,label='Open original'}){
 const c=usePortalClient(),[file,setFile]=useState(null),[err,setErr]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>()=>{if(file)URL.revokeObjectURL(file.url)},[file]);
 if(!id)return <small>Carrier report or authorization · original not shared</small>;
 return <div className={css.original}>{file?<><a href={file.url} target="_blank" rel="noreferrer">View {file.type==='application/pdf'?'PDF':'original'}</a> <a href={file.url} download={file.name}>Save</a> <button type="button" onClick={()=>setFile(null)}>Close</button>{file.type.startsWith('image/')&&<img src={file.url} alt={file.name}/>}</>:<button type="button" disabled={busy} onClick={async()=>{setBusy(true);setErr('');try{
 let q;
 if(wallet) q=c.from('rr_lease_wallet_documents').select('id,operator_id,file_name,mime_type,byte_size,sha256,chunk_count,is_ready').eq('operator_id',operatorId);
 else if(driverPreview) q=driverSharedDocuments(c,docFields);
 else q=c.from('rr_lease_documents').select(docFields);
 const {data,error}=localDocument&&!driverPreview?{data:localDocument,error:null}:await q.eq('id',id).eq('is_ready',true).single();if(error||!data)throw Error('Original unavailable');
 const blob=await loadSavedOriginal(c,wallet?{...data,storage_backend:'database'}:data,wallet?'rr_lease_wallet_download_chunk':undefined);
 setFile({url:URL.createObjectURL(blob),name:data.file_name,type:blob.type});
 }catch(e){setErr(e.message)}finally{setBusy(false)}}}>{busy?'Opening…':label}</button>}{err&&<p role="alert">{err}</p>}</div>;
}
const podFileTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

function PodUpload({loadId, loadNumber, brokerName, assignedLoad, stop, stopLabel, done, addendum=false, needsCorrection=false, transportFile, onFilePicked}) {
  const client = usePortalClient();
  const canScan = process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER !== 'false';
  const [file, setFile] = useState(null);
  const [fromBol,setFromBol]=useState(false);
  const brokerUpload=assignedLoad && !addendum && !needsCorrection && !client?.demoPickup &&
    assignedLoad.id!==trainingCardLoadId && stop?.arrivedAt && !stop.doneAt && !stop.arrivalNeedsReview;
  const recipient=brokerUpload ? deliveryRecipient(assignedLoad,stop) : '';
  const [broker, setBroker] = useState('');
  const [number, setNumber] = useState('');
  const [Scanner, setScanner] = useState(null);
  const [opening, setOpening] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [mailPending,setMailPending] = useState(false);
  const [error, setError] = useState('');
  const form = useRef(null);
  const fileInput = useRef(null);
  const chooseButton = useRef(null);
  const scannerPending = useRef(false);
  const scanButton = useRef(null);
  const submitButton = useRef(null);
  const errorBox = useRef(null);
  const viewButton = useRef(null);
  const intent = useRef(null);
  const lock = useRef(false);

  useEffect(() => {
    if (!error || !errorBox.current) return;
    errorBox.current.focus({preventScroll:true});
    const target = errorBox.current.closest('[data-pod-submit]') || errorBox.current;
    target.scrollIntoView({block:'center'});
  }, [error]);

  function selectFile(next,isBol=false) {
    if (!podFileTypes.includes(next.type) || next.size < 1 || next.size > 3 * 1024 * 1024) {
      throw Error('Choose a PDF, JPEG, PNG or WebP file up to 3 MiB.');
    }
    setFile(next);
    setFromBol(isBol);
    intent.current = null;
    setError('');
    setSent(false);
    requestAnimationFrame(() => {
      const button = submitButton.current;
      if (!button) return;
      button.focus({preventScroll:true});
      button.scrollIntoView({block:'center'});
    });
  }

  async function openScanner() {
    if (!canScan || scannerPending.current || Scanner || lock.current) return;
    if (!loadId && !form.current.reportValidity()) return;
    scannerPending.current = true;
    setError('');
    setOpening(true);
    try {
      const {default: PodScanner} = await import('roadready-pod-scanner');
      if (!PodScanner) throw Error('Scanner unavailable');
      if (scanButton.current && !scanButton.current.closest('details:not([open])')) setScanner(() => PodScanner);
    } catch {
      setError('The scanner could not open. Try again or choose a file.');
    } finally {
      scannerPending.current = false;
      setOpening(false);
    }
  }

  function openAssignedUpload(event) {
    const disclosure = event.currentTarget.parentElement;
    if (disclosure.open || file || transportFile || !canScan) return;
    event.preventDefault();
    disclosure.open = true;
    void openScanner();
  }

  function chooseOriginalFromScanner() {
    // The file picker needs the original tap, with the modal already dismissed on iOS.
    flushSync(() => setScanner(null));
    chooseButton.current?.focus({preventScroll:true});
    fileInput.current?.click();
  }

  function closeScanner(focusTarget) {
    setScanner(null);
    requestAnimationFrame(() => focusTarget.current?.focus());
  }

  async function sendPod(original, signed=true) {
    if (lock.current) throw Error('An upload is already in progress.');
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const reference = JSON.stringify([loadId, stop?.key, broker.trim(), number.trim()]);
      if (intent.current?.file !== original || intent.current.reference !== reference) {
        intent.current = {file:original, reference, id:crypto.randomUUID()};
      }
      const stopHeaders = stop ? {'X-Stop-Key': stop.key} : {};
      const result = await trackPodUpload(addendum
        ? withPodUploadDeadline(signal=>api(client, 'pod/addendum', original, {
            ...stopHeaders, 'Content-Type':original.type, 'X-Load-Id':loadId, 'X-Request-Id':intent.current.id,
            'X-File-Name':encodeURIComponent(original.name),
          },{signal}))
        : loadId ? uploadAssignedPod(api,client,intent.current,loadId,stop?.key)
        : withPodUploadDeadline(signal=>sendReservedPod(intent.current, async requestId => {
            const {uploadId} = await api(client, 'pod/create-upload', {
              requestId, loadId:null, broker:broker.trim(), loadNumber:number.trim(),
              fileName:original.name, mimeType:original.type, byteSize:original.size,
            },{},{signal});
            return api(client, 'pod/commit-upload', original, {
              ...stopHeaders, 'Content-Type':original.type, 'X-Upload-Id':uploadId,
            },{signal});
          })));
      if (stop && result.stopKey !== stop.key) throw Error('operator_request_failed');
      const receipt = confirmedPodMessage(result, loadId);
      setScanner(null);
      let message = stop ? receipt + ' · ' + stopLabel : receipt;
      if (brokerUpload && signed) {
        setMailPending(true);
        // A transport failure cannot undo an acknowledged file. Keep its
        // receipt and offer manual email recovery, never another upload.
        const status=recipient ? await trackPodUpload(emailUploadedPod(client,assignedLoad,stop,result,recipient)) : 'missing';
        message+=' · '+podEmailMessage(status);
      }
      setSent(true);
      setFile(null);
      intent.current = null;
      done({message, loadNumber:loadNumber || number.trim(), fileName:original.name});
    } catch (cause) {
      throw Error(podUploadMessage(cause));
    } finally {
      lock.current = false;
      setMailPending(false);
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (lock.current || opening || Scanner || !file) return;
    try { await sendPod(file,!fromBol); }
    catch (cause) { setError(cause.message); }
  }

  async function uploadScan(reviewedPdf) {
    await sendPod(reviewedPdf);
  }

  const content = <>
    <form ref={form} className={css.form} onSubmit={submit} data-operator-update-pending={Boolean(file || busy || opening || Scanner || viewing || (!sent && (broker || number)))}>
      {!loadId && <>
        <p>No rate confirmation yet? Enter the exact broker and load number. Gross stays unknown.</p>
        <label>Broker<input required pattern={'.*\\S.*'} disabled={busy} maxLength={200} value={broker} onChange={e => setBroker(e.target.value)}/></label>
        <label>Load number<input required pattern={'.*\\S.*'} disabled={busy} maxLength={120} value={number} onChange={e => setNumber(e.target.value)}/></label>
      </>}
      <input ref={fileInput} type="file" hidden accept={podFileTypes.join(',')} aria-label="Choose signed POD file"
        onChange={e => {
          const next = e.target.files?.[0];
          e.target.value = '';
          if (!next) return;
          try { selectFile(next); }
          catch (err) { setSent(false); setError(err.message); }
        }}/>
      {mailPending && <p role="status">POD saved · Submitting broker email…</p>}
      {file ? <>
        <div role="status" className={css.podSelection}>
          <small>{mailPending ? 'POD saved' : busy ? 'Uploading POD' : 'Ready to upload'}</small><strong>{file.name}</strong>
          {loadId && <small>{brokerName} · Load #{loadNumber}{stopLabel && ' · ' + stopLabel}</small>}
          {recipient && !fromBol && <small style={{overflowWrap:'anywhere'}}>Email signed POD to {recipient}</small>}
        </div>
        <div data-pod-submit="" className={css.podSubmit}>
          {error && <p ref={errorBox} tabIndex={-1} role="alert" className={css.podError}>{error}</p>}
          <button ref={submitButton} className={css.primary} type="submit" disabled={busy || opening}>
            {mailPending ? 'Submitting email…' : busy ? 'Uploading…' : recipient && !fromBol ? 'Upload & email broker' : 'Upload POD'}
          </button>
        </div>
        {file.type === 'application/pdf' && <button type="button" ref={viewButton} aria-haspopup="dialog"
          disabled={busy || opening} onClick={() => setViewing(true)}>View PDF</button>}
      </> : <small>PDF, JPEG, PNG or WebP · Up to 3 MiB</small>}
      {!file && transportFile && loadId && <button type="button" className={css.primary} onClick={()=>{
        try { selectFile(transportFile,true); onFilePicked(); }
        catch (err) { setError(err.message); }
      }}>Use scanned BOL for load #{loadNumber}</button>}
      <div className={css.podSources}>
        {canScan && <button type="button" className={file ? undefined : css.primary} ref={scanButton} data-scan-signed-pod="" aria-haspopup="dialog"
          disabled={busy || opening} onClick={openScanner}>{opening ? 'Opening scanner…' : 'Scan POD'}</button>}
        <button type="button" ref={chooseButton} disabled={busy || opening} onClick={() => fileInput.current.click()}>Choose file</button>
      </div>
      {!file && error && <p ref={errorBox} tabIndex={-1} role="alert" className={css.podError}>{error}</p>}
    </form>
    {viewing && file && <PdfDialog heading="Signed POD" cachedBlob={file} onClose={() => {
      setViewing(false);
      requestAnimationFrame(() => viewButton.current?.focus({preventScroll:true}));
    }}/>}
    {Scanner && <Scanner brokerRecipient={recipient} loadLabel={[loadNumber || number.trim(),stopLabel].filter(Boolean).join(' · ')} onChooseFile={chooseOriginalFromScanner} onCancel={() => closeScanner(scanButton)} onUpload={uploadScan}/>}
  </>;
  if (!loadId) return content;
  const panelId = stop ? 'rr-delivery-pod-'+loadId+'-'+stop.key : undefined;
  if (file) return <div id={panelId} className={css.uploadControl}>{content}</div>;
  return <details id={panelId} className={css.uploadControl}>
    <summary onClick={openAssignedUpload}>{addendum || needsCorrection ? 'Add corrected POD' : 'Add POD'}{stopLabel && ' for ' + stopLabel}</summary>
    {content}
  </details>;
}
function Stop({label,address,at,zone,schedule,reference}){
 return <section className={css.stop}><small>{label}</small><strong>{address||'Address pending'}</strong><p>{schedule||appointment(at,zone)||'Appointment pending'}</p>{reference&&<p>Reference: {reference}</p>}{address&&<a target="_blank" rel="noreferrer" href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(address)}>Open in Google Maps</a>}</section>;
}
function LoadDetails({load:sourceLoad,previous,pods,driverView,driverPreview=false,personalLayout,refresh,done,acceptsAddendum,initialOpen,transportFile,onFilePicked,completed:inHistory=false,onProgress,displayMode,reviewDelivery,onOpenInvoice}){
 const [openedHistory,setOpenedHistory]=useState(false);
 const readDetails=!inHistory || openedHistory;
 const [started,setStarted]=useState(false);
 const [startAction,setStartAction]=useState('');
 const [chooseDelivery,setChooseDelivery]=useState(false);
 const [pickupPanel,setPickupPanel]=useState(null);
 const [pickupReceipt,setPickupReceipt]=useState(null);
 const [poSubmission,setPoSubmission]=useState(null);
 const startReply=useRef(null);
 useEffect(()=>()=>{startReply.current?.(false);startReply.current=null;},[]);
 useEffect(()=>{if(sourceLoad.status!=='staging')setStarted(false);},[sourceLoad.status]);
 const load=React.useMemo(()=>started && sourceLoad.status==='staging' ? {...sourceLoad,status:'assigned'} : sourceLoad,[started,sourceLoad]);
 const staged=personalLayout && !driverView && !driverPreview && !inHistory && load.load_type==='FREIGHT' && load.status==='staging';
 function confirmStart(action) {
   if(!staged)return Promise.resolve(true);
   if(startReply.current)return Promise.resolve(false);
   setStartAction(action);
   return new Promise(resolve=>{startReply.current=resolve;});
 }
 function finishStart(ok) {
   const resolve=startReply.current;
   startReply.current=null;
   flushSync(()=>{setStartAction('');if(ok)setStarted(true);});
   resolve?.(ok);
   if(ok)done();
 }
 const [documentRetry,retryDocuments]=useState(0);
 const c=usePortalClient(),docs=useRead(()=>{
   const query = driverPreview ? driverSharedDocuments(c,docFields) : c.from('rr_lease_documents').select(docFields).eq('is_ready',true);
   return rows(query.eq('load_id',load.id).order('is_current',{ascending:false}).order('id'));
 },[c,load.id,refresh,driverPreview,documentRetry],{enabled:readDetails,keepWhileRefreshing:true,offlineKey:'docs:'+load.id});
 const [routeVersion,setRouteVersion]=useState(0);
 const {queue:arrivals,entries:arrivalEntries}=useArrivalSnapshot();
 // Route evidence keeps missing-paperwork and unfinished-stop badges truthful,
 // even while a completed card is collapsed. Only its documents are deferred.
 const route=useRead(()=>rpc(c,'rr_lease_driver_route',{p_load_id:load.id}),[c,load.id,refresh,routeVersion],{keepWhileRefreshing:true,offlineKey:'route:'+load.id});
 useEffect(()=>{
   if (!personalLayout || !route.value?.length) return;
   const url=new URL(window.location.href);
   const target=detentionFromUrl(url);
   if (!target || load.id!==target.loadId || load.operator_id!==target.operatorId) return;
   const element=document.getElementById('rr-detention-'+load.id+'-'+target.stopKey);
   if (!element) return;
   for (let parent=element.closest('details');parent;parent=parent.parentElement?.closest('details')) parent.open=true;
   element.scrollIntoView({block:'center'});
   for (const name of ['detentionLoad','detentionStop','detentionOperator']) url.searchParams.delete(name);
   window.history.replaceState(window.history.state,'',url);
 },[personalLayout,load.id,load.operator_id,route.value]);
 const activeFreight=load.load_type==='FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status);
 const pending=pods.some(x=>x.review_status==='PENDING'),approved=pods.some(x=>x.review_status==='APPROVED'&&x.document_id===load.final_pod_id),rejected=!approved&&!pending&&pods.some(x=>x.review_status==='REJECTED');
 const ratecon = currentRateConPdf(docs.value,load.id);
 const rateRevision=ratecon && ratecon.id+':'+ratecon.sha256;
 const [review,setReview] = useState(null);
 const cacheReview = React.useCallback(result => setReview({...result,revision:rateRevision}), [rateRevision]);
 const podStatus = pending || approved ? 'POD received' : rejected ? 'POD needs correction' : '';
 const status = load.load_type==='TONU'?'TONU · cancelled':load.status.replaceAll('_',' ');
 const canUpload = acceptsAddendum || (activeFreight && load.billing_channel==='FIRSTLINE_FACTORED');
 const pod = canUpload && !driverPreview && <PodUpload loadId={load.id} loadNumber={load.load_number} brokerName={load.broker_name} needsCorrection={rejected} addendum={acceptsAddendum} done={done} transportFile={transportFile} onFilePicked={onFilePicked}/>;
 const deliveries = route.value?.filter(stop=>stop.kind==='delivery') || [];
 const deliveryPaperwork=canUpload || (staged && load.billing_channel==='FIRSTLINE_FACTORED');
 async function showPaperwork(stop,options) {
   const type=stop.kind==='pickup' ? 'BOL' : 'POD';
   const label=(stop.kind==='pickup' ? 'pickup' : 'delivery')+' '+stop.number;
   if(!await confirmStart('add a '+type+' for '+label))return;
   if(stop.kind==='pickup')setPickupPanel(stop.key);
   openStopPaperwork(load.id,stop,options);
 }
 function selectPodDelivery(stop) {
   flushSync(()=>setChooseDelivery(false));
   void showPaperwork(stop);
 }
 const documented = deliveries.filter(stop=>stop.pods.some(isFiledPod)).length;
 const arrivalActive = personalLayout && load.load_type === 'FREIGHT' && ['assigned', 'picked_up'].includes(load.status);
 // Keep out-of-order confirmation when earlier paperwork is genuinely open.
 const expectedStop = expectedArrivalStop(route.value||[],load.status,{
   activeDriver:arrivalActive && !driverPreview && !['featured-next','upcoming','planned','review'].includes(displayMode),
   pendingAt:stop=>arrivals && arrivalEntries[arrivals.lookup(load.id,stop.key)],
 });
 const stops = route.value;
 const progress = React.useMemo(() => driverLoadProgress(load, stops, {received:pending || approved, rejected}),
   [load, stops, pending, approved, rejected]);
 const completed = inHistory || (personalLayout && progress.finished);
 useEffect(() => {
   if (!onProgress || !stops?.length || load.load_type !== 'FREIGHT') return;
   const finishDay = progress.finishedAt === null ? null : chicagoDay(new Date(progress.finishedAt));
   onProgress(load,{
     revision:load.updated_at || load, finished:progress.finished, finishedAt:progress.finishedAt, day:finishDay,
     activity:stopActivity(stops), issues:progress.issues.join(' · '),
     openTerminal:stops.some(stop=>stop.terminalWorkflow && !stop.doneAt),
     ...(progress.finished && {loadNumber:load.load_number,
       stopSummary:stops.filter(stop=>!stopStillOpen(stop,stops,load.status)).length+' of '+stops.length+' stops',
       ...completedPaperwork(deliveries,podStatus==='POD received')}),
   });
 }, [onProgress, stops, load, progress, deliveries.length, documented, podStatus]);
 const routePodStatus = deliveries.length > 1 ? (documented ? 'PODs received · ' + documented + '/' + deliveries.length : '') : podStatus;
 function stopControls(stop,label,phoneTools,focused=false) {
   const guide = personalLayout && (staged || arrivalActive || stop.arrivedAt);
   const pickup = stop.kind === 'pickup';
   const hasDocumentTool = personalLayout && (pickup ? staged || activeFreight : deliveryPaperwork);
   const panelId = (pickup ? 'rr-pickup-bol-' : 'rr-delivery-pod-') + load.id + '-' + stop.key;
   const pickupUpload=personalLayout && pickup && load.load_type==='FREIGHT' && (activeFreight || !!stop.doneAt) && (!driverPreview || (arrivalActive && !completed));
   const canAdd=hasDocumentTool && (!driverPreview || pickupUpload);
   const pickupDocs=pickup && hasDocumentTool && deliveryPaperwork && deliveries.length>0;
   const quickTools = personalLayout && <div className={css.stopTools} data-pickup-docs={pickupDocs || undefined} role="group" aria-label={label + ' tools'}>
     <BrokerEmail load={load} stop={stop} label={label}/>
     {canAdd && <button type="button" disabled={!canAdd} aria-controls={staged || !canAdd ? undefined : panelId} onClick={()=>showPaperwork(stop)}>
       <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M14 3H5v18h14V8zM14 3v6h5M8 14h7m-3.5-3.5v7"/></svg>
       {pickup ? 'Add BOL' : 'Add POD'}
     </button>}
     {pickupDocs && !driverPreview && <button type="button" disabled={driverPreview} aria-haspopup="dialog"
       onClick={()=>setChooseDelivery(true)}><span aria-hidden="true">＋</span> Add POD</button>}
     {phoneTools}
   </div>;
   const canComplete = personalLayout && activeFreight && stopStillOpen(stop,route.value,load.status) &&
     (!completed || (pickup && progress.issueStopKeys.has(stop.key)));
   const completion = (waiting=false) => canComplete && !driverPreview && <Action className={css.stopDone} disabled={waiting} run={async () => {
       const saved = await rpc(c,'rr_lease_driver_stop_done',{p_load_id:load.id,p_stop_key:stop.key});
       if (saved !== true) throw Error('Completion could not be confirmed. Refresh this load and try again.');
     }} done={() => setRouteVersion(v => v+1)}>{waiting ? 'Waiting for arrival to sync…' : 'Complete ' + label.toLowerCase()}</Action>;
   // Keep the official route for direct actions, including ad hoc uploads.
   const wizardStop=guide && arrivalActive && !completed && !driverPreview && stopStillOpen(stop,stops,load.status)
     ? arrivals?.wizardStop?.(load,stop) || stop : stop;
   const pickupWizard=guide && pickupUpload && !stop.arrivalNeedsReview &&
     (wizardStop.arrivedAt || stop.terminalProgress?.checkedInAt || stop.pickupReopened) && <PickupWizard key={load.id+':'+stop.key} client={c}
       load={load} stop={wizardStop} label={label} office={driverPreview} refreshKey={refresh+':'+routeVersion} transportFile={driverPreview?null:transportFile}
       onFilePicked={onFilePicked} onChanged={()=>setRouteVersion(v=>v+1)}
       onPoSubmit={()=>setPoSubmission({loadId:load.id,stopKey:stop.key,at:Date.now()})}
       onReceipt={receipt=>setPickupReceipt({loadId:load.id,label,receipt})}/>;
   const needsPodCorrection=stop.pods.some(p=>p.rejected) && !stop.pods.some(p=>!p.rejected);
   const deliveryWizard=guide && !pickup && !driverPreview && canUpload && !acceptsAddendum && !needsPodCorrection &&
     wizardStop.arrivedAt && !stop.arrivalNeedsReview && <DeliveryWizard key={load.id+':'+stop.key} client={c} requestApi={api}
       load={load} stop={wizardStop} label={label} refreshKey={refresh+':'+routeVersion} onChanged={()=>setRouteVersion(v=>v+1)}
       onReceipt={message=>done({message,loadNumber:load.load_number})}/>;
   const pickupPanelView = !pickupWizard && pickupUpload && <PickupBol key={'bol-'+load.id+'-'+stop.key} office={driverPreview}
       autoOpen={Boolean(stop.pickupReopened || pickupPanel===stop.key)}
       requestApi={api} load={load} stop={stop} label={label} onSaved={()=>setRouteVersion(v=>v+1)} transportFile={driverPreview ? null : transportFile} onFilePicked={onFilePicked}/>;
   return <div className={css.stack} id={'rr-detention-'+load.id+'-'+stop.key}>
     {arrivalActive&&!stop.doneAt&&load.id!==trainingCardLoadId&&<DriverBrokerRequirements client={c} loadId={load.id} stopKey={stop.key} phase={stop.kind} refreshKey={refresh+':'+routeVersion}/>}
     {stop.pickupReopened && pickupPanelView}
     {guide && <StopArrivalGuide focused={focused} pickupWizard={pickupWizard || deliveryWizard} pickupContacts={phoneTools} ratecon={ratecon} key={load.id + ':' + stop.key} readOnly={driverPreview} client={c} route={stops}
       load={load} stop={{...stop,address:stopPresentation(load,stop,stops).address}} label={label} quickTools={quickTools} completionAction={completion} canFile={hasDocumentTool} openPaperwork={options=>showPaperwork(stop,options)} canArrive={!completed && (arrivalActive || staged) && stopStillOpen(stop,route.value,load.status)} isExpected={expectedStop?.key === stop.key}
       beforeArrival={staged ? ()=>confirmStart('record your arrival at '+label.toLowerCase()+' · '+(stop.place || stop.address || 'this stop')) : undefined}
       recordArrival={() => rpc(c, stop.autoBrokerArrivalEnabled ? 'rr_driver_stop_arrive_notify' : 'rr_lease_driver_stop_arrive', {p_load_id:load.id, p_stop_key:stop.key})}
       onRecorded={action=>{
         setRouteVersion(version=>version+1);
         if(action==='review-pod' && !driverPreview && !acceptsAddendum && !inHistory && load.id!==trainingCardLoadId)
           reviewDelivery?.({load,route:stops,stop,label});
       }}/>}
     {!stop.pickupReopened && pickupPanelView}
     {!guide && <>{quickTools}{completion()}</>}
     {!personalLayout && stop.doneAt && <strong className={css.green}>{label} done ✓</strong>}
     {stop.pods.map(p=><div key={p.id}>
       {p.original ? <OriginalLink id={p.id} document={p.localDocument} driverPreview={driverPreview} label={(p.rejected ? 'Rejected POD · ' : p.pending?'Saved POD · ':'View POD · ') + p.name}/> : <small>{p.name} · Received for review</small>}
     </div>)}
     {personalLayout && !driverPreview && canUpload && stop.kind==='delivery' && !deliveryWizard && <PodUpload loadId={load.id} loadNumber={load.load_number} brokerName={load.broker_name}
       assignedLoad={completed ? null : load} stop={stop} stopLabel={label} needsCorrection={stop.pods.some(p=>p.rejected) && !stop.pods.some(p=>!p.rejected)}
       addendum={acceptsAddendum} done={done} transportFile={transportFile} onFilePicked={onFilePicked}/>}
   </div>;
 }
 const more = <>
 <h3>Broker rules</h3><dl className={css.pairs}>{['tracking','detention','layover','lumper','podDeadline'].map(k=><div key={k}><dt>{k==='podDeadline'?'POD deadline':k}</dt><dd>{load.broker_rules?.[k]||'Not confirmed'}</dd></div>)}</dl>
 {load.reefer_instructions&&<p>{load.reefer_instructions}</p>}{load.steps?.map((s,i)=><p key={i}><strong>{s.title}</strong> · {s.detail}</p>)}
 <p>{!personalLayout && <>Recorded gross: {money(load.gross_cents)} · </>}{load.payment_deadline?'Payment deadline '+formatDay(load.payment_deadline):'Payment deadline pending'}</p>
 <ReadState state={docs}>{ds=><div className={css.stack}>{ds.map(d=><OriginalLink key={d.id} id={d.id} driverPreview={driverPreview} label={d.kind==='ratecon' && !personalLayout?'View Rate Con PDF':d.kind+' · '+d.file_name}/>)}</div>}</ReadState>
 {pods.filter(x=>x.review_status==='REJECTED').map(x=><p className={css.red} key={x.document_id}>Rejected: {x.rejection_reason}</p>)}
 </>;
 function personalCard(acceptance) {
   const completedActions=completed && !driverPreview && load.load_type==='FREIGHT' &&
     !load.cancelled_at && !isTestLoad(load) && load.id!==trainingCardLoadId && <>
       <LoadSupplements client={c} load={load} onSaved={()=>done()}/>
       <ProductReturn client={c} load={load}/>
       {docs.value?.filter(d=>d.kind==='supporting' && d.load_id===load.id && d.is_ready &&
         /^(Photo|Additional POD|Document|Return photo) - /.test(d.file_name)).map(d=>
           <OriginalLink key={d.id} id={d.id} label={d.file_name}/>)}
     </>;
   const renderRateCon=!acceptance?.control && ratecon ? ({label,className,ariaLabel})=>
     <PilotRateconReview key={rateRevision} client={c} doc={ratecon} driverPreview={driverPreview} offerOriginal
       review={review?.revision===rateRevision?review:null} onReviewed={cacheReview}
       label={label} className={className} ariaLabel={ariaLabel}/> : null;
   const rateConAction=renderRateCon ? renderRateCon({label:'Rate Con PDF'})
     : !acceptance?.control && docs.error && load.load_type==='FREIGHT' && <button type="button" onClick={()=>retryDocuments(n=>n+1)}>Retry Rate Con</button>;
   const controls = <>
     {acceptance?.control}
     {acceptance?.issue}
     {!driverView && !deliveries.length && pod}
   </>;
   return <>
     {arrivalActive && !inHistory && !load.cancelled_at && !isTestLoad(load) && load.id!==trainingCardLoadId &&
       <PickupPoStatus key={load.id} driver={driverView&&!driverPreview} client={c.networkClient||c} load={load} stops={stops} submission={poSubmission?.loadId===load.id?poSubmission:null}/>}
     <LoadCard rateConAction={rateConAction} renderRatePrice={renderRateCon} completedActions={completedActions} onOpenChange={opened=>{if(opened)setOpenedHistory(true);}} pickupReceipt={pickupReceipt?.loadId===load.id?pickupReceipt:null} load={load} previous={previous} displayMode={displayMode} documents={docs.value} pods={pods} finishedAt={progress.finishedAt} driverPreview={driverPreview} completed={completed} correction={rejected} completionIssues={progress.issues} issueStopKeys={progress.issueStopKeys}
     brokerAction={(stop,facilityCalls) => <BrokerCall load={load} stop={stop} facilityCalls={facilityCalls}/>} invoiceAction={inHistory&&onOpenInvoice&&canOpenFreightInvoice(load)?<button type="button" onClick={()=>onOpenInvoice(load.id)}>Invoice</button>:null} status={acceptance?.status || status} route={route.value} routeError={route.error} stopControls={stopControls} arrivalActive={arrivalActive || staged} podStatus={routePodStatus} controls={controls} initialOpen={initialOpen && Boolean(stops || route.error)} gross={money(load.gross_cents)}>
     {acceptance?.broker}{more}
   </LoadCard>
   {startAction && <StartLoadDialog load={load} action={startAction} finish={finishStart} checkStatus={async signal=>{
     requireOperatorConnection();
     const {data,error}=await c.from('rr_lease_loads').select('id,operator_id,status').eq('id',load.id).eq('operator_id',load.operator_id).abortSignal(signal);
     const current=!error&&Array.isArray(data)&&data.find(row=>row.id===load.id&&row.operator_id===load.operator_id);
     if(current?.status==='assigned')return true;
     if(current?.status==='staging')return false;
     throw Error('Could not confirm the current load status. Refresh the load and check again.');
   }} activate={async signal=>{
     requireOperatorConnection();
     const {data:confirmed,error}=await c.rpc('rr_start_my_staged_freight',{p_load_id:load.id}).abortSignal(signal);
     if(error||confirmed!==true)throw Error('Start was not confirmed.');
   }}/>}
   {chooseDelivery && <DeliveryPicker deliveries={deliveries} select={selectPodDelivery} cancel={()=>setChooseDelivery(false)}/>}
   </>;
 }
 if (personalLayout) {
   return driverView
     ? <RateconDriverTest load={load} refresh={refresh}>{personalCard}</RateconDriverTest>
     : personalCard(null);
 }
 return <details className={css.panel}><summary><span><strong>{load.load_number}</strong><small>{load.broker_name} · {load.status.replaceAll('_',' ')}</small></span><span className={load.load_type==='TONU'||approved?css.green:rejected?css.red:css.yellow}>{load.load_type==='TONU'?'TONU · cancelled':approved?'POD approved':rejected?'POD rejected':pending?'POD review':'Awaiting documents'}</span></summary><div className={css.detail}>
 {route.value?.length ? <div className={css.grid}>{route.value.map(s=><div key={s.key}><Stop label={(s.kind==='pickup'?'Pickup ':'Delivery ')+s.number} address={s.address} at={s.at} zone={s.zone} schedule={s.schedule} reference={s.reference}/>{stopControls(s,s.kind==='pickup'?'Pickup':'Delivery '+s.number)}</div>)}</div> : <div className={css.grid}><Stop label="Pickup" address={load.pickup_address} at={load.pickup_at} zone={load.pickup_timezone} reference={load.pickup_number}/><Stop label="Delivery" address={load.delivery_address} at={load.delivery_at} zone={load.delivery_timezone} reference={load.delivery_number}/></div>}
 {more}{pod}
 </div></details>;
}
function Loads({operator,driverView,driverPreview=false,personalLayout,refresh,done,transportFile,onFilePicked,onOpenInvoice,savedLoad,onCloseSavedLoad}){
 const c=usePortalClient(),state=useRead(async()=>{
   const [loads,pods]=await Promise.all([allRows(()=>{
     let query=c.from('rr_lease_loads').select(loadFields+',billing_channel,broker_rules,final_pod_id,ledger_mode,cancelled_at,load_type,tonu_confirmation_id,pod_received_at,updated_at').eq('operator_id',operator.id);
     if (driverPreview) query=query.neq('status','staging');
     return query.order('updated_at',{ascending:false}).order('id');
   }),rpc(c,'rr_lease_step3_pod_status',{p_operator_id:operator.id})]);
   let openTerminalIds=[],terminalError='';
   if (personalLayout && loads.some(load=>load.status==='delivered')) {
     const result=await c.rpc('rr_driver_open_terminal_loads',{p_operator_id:operator.id});
     if (!result.error) openTerminalIds=result.data || [];
     else if (!['PGRST202','42883'].includes(result.error.code)) terminalError='Could not check for unfinished terminal stops. Refresh to retry.';
   }
   return {loads:loads.filter(l=>!isRetiredTestLoad(l)),pods,openTerminalIds,terminalError};
 },[c,operator.id,refresh,driverPreview,personalLayout],{keepWhileRefreshing:true,offlineKey:'loads'});
 const warmKey=JSON.stringify((state.value?.loads||[]).filter(load=>!isRetiredTestLoad(load)&&(['assigned','picked_up'].includes(load.status)||(state.value?.openTerminalIds||[]).includes(load.id))).map(load=>[load.id,load.updated_at,load.status]));
 useEffect(()=>{if(!c.operatorLocalFirst||!state.value)return;const job=warmOperatorReads(c,operator,state.value.loads.filter(load=>!isRetiredTestLoad(load)&&(['assigned','picked_up'].includes(load.status)||(state.value.openTerminalIds||[]).includes(load.id))),{driverPreview});return()=>job.cancel();},[c,operator.id,warmKey,driverPreview]);
 const emptyOrigins=React.useMemo(()=>previousDeliveries((state.value?.loads || []).filter(l=>!isTestLoad(l))),[state.value]);
 const corrections = useRead(async () => {
   const {data, error} = await c.rpc('rr_lease_pod_correction_loads', {p_operator_id:operator.id});
   if (error?.code === 'PGRST202' || error?.code === '42883') return [];
   if (error) throw Error('Could not check which deliveries accept corrections.');
   return data || [];
 }, [c,operator.id,refresh], {keepWhileRefreshing:true});
 const [week,setWeek]=useState(()=>currentWeek());
 const [routeProgress,setRouteProgress]=useState({});
 // Keep the review outside the route card. The last delivery moves the
 // whole card to history immediately after completion.
 const [podReview,setPodReview]=useState(null);
 const currentReview=!driverPreview && podReview?.load.operator_id===operator.id ? podReview : null;
 useEffect(()=>{
   if(!currentReview || currentReview.files || currentReview.failed)return;
   let active=true;
   const {load,route,stop}=currentReview;
   pendingDeliveryFiles(c,load,route,stop).then(files=>{
     if(active)setPodReview(files.length?{...currentReview,files}:null);
   }).catch(()=>{if(active)setPodReview({...currentReview,failed:true});});
   return ()=>{active=false;};
 },[c,currentReview]);
 const [recentCompletion,setRecentCompletion]=useState(null);
 const observations=useRef({});
 const reportProgress=React.useCallback((load,report) => {
   const known=observations.current[load.id];
   if (known && Object.keys(report).every(key=>known[key]===report[key])) return;
   observations.current[load.id]=report;
   setRouteProgress(previous=>({...previous,[load.id]:report}));
   if (known && !known.finished && report.finished) setRecentCompletion({id:load.id,operatorId:load.operator_id});
 },[]);
 const unassignedUpload = !driverPreview && <details className={css.panel}><summary>Add POD without a load</summary><div className={css.detail}><PodUpload done={done}/></div></details>;
 return <div className={css.stack}>
 {transportFile && <aside className={css.podReceipt} data-operator-update-pending="true">
   <div role="status"><strong>Choose the load for this BOL</strong><small>Open Pickup BOL at the matching pickup to use your scan.</small></div>
   <button type="button" onClick={onFilePicked}>Dismiss scan</button>
 </aside>}
 {currentReview?.files && <StopDocumentComposer client={c} load={currentReview.load} stop={currentReview.stop} label={currentReview.label}
   files={currentReview.files} onClose={()=>setPodReview(null)}/>}
 {currentReview?.failed && <aside className={css.podReceipt}>
   <p role="alert">POD saved. Open {currentReview.label} to check the broker email status.</p>
   <button type="button" onClick={()=>setPodReview(null)}>Close</button>
 </aside>}
 {!personalLayout && unassignedUpload}
 <ReadState state={state}>{({loads:storedLoads,pods,openTerminalIds,terminalError})=>{
 const loads=storedLoads.filter(l=>!isRetiredTestLoad(l));
 const isOperationallyFinished = load => {
   const progress = routeProgress[load.id];
   return personalLayout && progress?.revision === (load.updated_at || load) && progress.finished;
 };
 const openTerminals=new Set(openTerminalIds);
 const active = loads.filter(load => {
   const report=routeProgress[load.id];
   const open=report?.revision===(load.updated_at || load) ? report.openTerminal : openTerminals.has(load.id);
   return (['staging','assigned','picked_up'].includes(load.status) || (load.status==='delivered' && personalLayout && open)) && !isOperationallyFinished(load);
 });
 const history = loads.filter(load => {
   if (active.includes(load)) return false;
   const rejected = pods.some(p => p.load_id === load.id && p.review_status === 'REJECTED');
   const fallbackTime = personalLayout ? Date.parse(load.pod_received_at || load.updated_at) : NaN;
   const date = load.actual_delivery_date || load.cancelled_at?.slice(0,10) ||
     (isOperationallyFinished(load) ? routeProgress[load.id].day : null) ||
     (Number.isFinite(fallbackTime) ? chicagoDay(new Date(fallbackTime)) : null);
   if (!load.actual_delivery_date && rejected && !isOperationallyFinished(load)) return true;
   return date ? date >= week && date < moveDay(week,7) : personalLayout;
 });
 const card=(load,completed=false,displayMode)=> <LoadDetails initialOpen={!completed && (displayMode==='current' || displayMode==='featured-next' || displayMode==='only-planned' || (!personalLayout && load.id===active[0]?.id))}
   completed={completed} reviewDelivery={setPodReview} displayMode={displayMode} onProgress={personalLayout ? reportProgress : undefined}
   acceptsAddendum={corrections.value?.includes(load.id) || false} key={load.id} load={load} previous={emptyOrigins.get(load.id)}
   transportFile={transportFile} onFilePicked={onFilePicked} pods={pods.filter(p=>p.load_id===load.id)}
   driverView={driverView} driverPreview={driverPreview} personalLayout={personalLayout} refresh={refresh} done={done} onOpenInvoice={onOpenInvoice}/>;
 // A held step can belong to a completed load outside the current week.
 if (savedLoad?.operatorId===operator.id && personalLayout && !driverPreview) {
   const target=loads.find(load=>load.id===savedLoad.loadId && load.operator_id===operator.id);
   const current=active.includes(target);
   return <section aria-label="Saved load" className={css.stack}>
     <button type="button" onClick={onCloseSavedLoad}>‹ All loads</button>
     {target?<>{!current&&<p>Tap the load to see its history and files.</p>}{card(target,!current,current?'current':'history')}</>:
       <p role="alert">This load is unavailable in your workspace. Check the assignment with dispatch.</p>}
   </section>;
 }
 const historyWeek=<label>Week<input type="date" value={week} onChange={e=>{if(e.target.value)setWeek(weekStart(e.target.value))}}/></label>;
 const previous=history.map(load => card(load,personalLayout));
 if (!personalLayout) return <><h2>Active loads</h2>{active.length ? active.map(load => card(load)) : <p>No assigned loads.</p>}
   {historyWeek}<h2>Delivery history</h2>{corrections.error && <p role="alert">{corrections.error}</p>}
   {previous.length ? previous : <p>No completed loads in this week.</p>}</>;
 const receipt=recentCompletion?.operatorId===operator.id ? routeProgress[recentCompletion.id] : null;
 const {current,upcoming,planned,review}=driverItinerary(active,routeProgress,{showNext:receipt?.finished,openTerminals});
 const sortedHistory=[...history].sort((a,b)=>{
   const date = l => routeProgress[l.id]?.finishedAt ?? (Date.parse(l.actual_delivery_date || l.cancelled_at || l.pod_received_at || l.updated_at) || 0);
   return date(b)-date(a);
 });
 return <>{[
   terminalError && <p key="terminal-error" role="alert">{terminalError}</p>,
   receipt?.finished && (!(driverView || driverPreview) || !active.length) && <aside key="receipt" className={css.tripReceipt} role="status">
     <span aria-hidden="true">✓</span><strong>Delivery complete</strong>
     <span className={css.receiptDocument}>#{receipt.loadNumber} · {receipt.stopSummary}</span>
     <span className={css.receiptDocument}>On server · {receipt.podSummary}</span>
     <span className={css.receiptDocument}><DeliveryReceipt client={c} loadId={recentCompletion.id} receipt={receipt} refresh={refresh}/></span>
     {receipt.issues && <small>{receipt.issues}</small>}
   </aside>,
   current && <h2 key="active-title" className={css.screenReaderOnly}>Active loads</h2>,
   current && card(current,false,'current'),
   upcoming.length>0 && <h2 key="next-title" className={css.queueHeading}>Up next</h2>,
   ...upcoming.map((load,index)=>card(load,false,!current && index===0 ? 'featured-next' : 'upcoming')),
   planned.length>0 && <h2 key="planned-title" className={css.queueHeading}>{!current && !upcoming.length ? 'Active loads' : 'Planned loads'}</h2>,
   ...planned.map((load,index)=>card(load,false,!current && !upcoming.length && index===0 ? 'only-planned' : 'planned')),
   review.length>0 && <h2 key="review-title" className={css.queueHeading}>Check route or pickup time</h2>,
   ...review.map(load=>card(load,false,'review')),
   !current && !upcoming.length && !planned.length && !review.length && <p key="no-active">No assigned loads.</p>,
   <div key="history-title" className={css.tripHistoryHeading}><h2>Completed loads<span aria-label={history.length+' loads'}>{history.length}</span></h2>
     <details className={css.weekFilter}><summary>Week of {formatDay(week)}</summary>{historyWeek}</details>
   </div>,
   corrections.error && <p key="corrections-error" role="alert">{corrections.error}</p>,
   ...(sortedHistory.length ? sortedHistory.map(load=>card(load,true,'history')) : [<p key="no-history">No completed loads in this week.</p>])
 ]}</>}}</ReadState>{personalLayout && unassignedUpload}</div>;
}
export function CompanyNumbers({week,refresh,ownOnly=false}){
 const c=usePortalClient(),state=useRead(()=>rpc(c,'rr_lease_step3_company_summary',{p_week:week}),[c,week,refresh]);
 return <ReadState state={state}>{s=><div className={css.stack}><dl className={css.pairs}>{[['Own truck verified revenue',s.ownGrossCents],['Own recorded expenses',s.recordedOwnExpensesCents],['Own recorded margin',s.ownRecordedMarginCents],...(!ownOnly?[['Leased operator commissions',s.commissionCents],['Verified FirstLine fees',s.verifiedFirstLineFeesCents],['Recorded company margin',s.recordedMarginCents]]:[])].map(([label,val])=><div key={label}><dt>{label}</dt><dd>{money(val)}</dd></div>)}</dl>{!ownOnly&&<p className={css.yellow}>{s.pendingFirstLineEvents} factor events pending review. Recorded margin excludes unrecorded costs and unverified events; full net profit is not yet confirmed.</p>}</div>}</ReadState>;
}
const driverTabs = [
  {key:'load', label:'LOAD', icon:<><path d="M2 6h12v10H8m-4 0H2V6m12 3h4l4 5v3h-2m-4 0h-2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="17" r="2"/></>},
  {key:'pay', label:'PAY', icon:<><path d="M4 7.5V6a2 2 0 0 1 2-2h11v3M4 8h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2Z"/><path d="M20 12h-4a2 2 0 0 0 0 4h4"/></>},
  {key:'docs', label:'DOCS', icon:<><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h4M9 12h6M9 16h6"/></>},
  {key:'truck', label:'TRUCK', icon:<path d="M14.5 6.6a5.2 5.2 0 0 0-6.4 6.5l-4.9 4.8a2.1 2.1 0 1 0 3 3l4.8-4.9A5.2 5.2 0 0 0 17.5 9l-3.1 3.1-2.6-2.6 3.1-3.1z"/>},
];

export default function Step3Workspace({operator,session,operators,workspacePicker,onSignOut,openNotice,onNoticeOpened,onDismissNotice,onOpenSaved,offlineStatus,saveStatus}){
 const arrivalClient=usePortalClient();
 const offlineScope=React.useMemo(()=>({userId:session.user.id,operatorId:operator.id}),[session.user.id,operator.id]);
 useEffect(()=>{const binding=bindOperatorOfflineScope(arrivalClient,offlineScope);return()=>unbindOperatorOfflineScope(arrivalClient,binding);},[arrivalClient,offlineScope]);
 const [connected,setConnected]=useState(()=>typeof navigator==='undefined'||navigator.onLine!==false);
 useEffect(()=>{const change=()=>setConnected(navigator.onLine!==false);window.addEventListener('online',change);window.addEventListener('offline',change);return()=>{window.removeEventListener('online',change);window.removeEventListener('offline',change);};},[]);
 const [tab,setTab]=useState('load'),[refresh,setRefresh]=useState(0),[chosenDark,setDark]=useState(null);
 const own=operator.workspace_kind==='carrier'&&operator.carrier_user_id===session.user.id;
 const company=operators.some(o=>o.workspace_kind==='carrier'&&o.carrier_user_id===session.user.id);
 const driverView=operator.workspace_kind==='leased' && operator.driver_user_id===session.user.id;
 const driverPreview=operator.workspace_kind==='leased' && operator.carrier_user_id===session.user.id && !driverView;
 const personalLayout=own || driverView || driverPreview;
 const [podLoadId,setPodLoadId]=useState(null);
 const [dispatchSnapshot,setDispatchSnapshot]=useState(null);
 const [directInvoice,setDirectInvoice]=useState(null);
 const loadScreen=personalLayout && tab==='load' && directInvoice?.operatorId!==operator.id;
 const [systemDark,setSystemDark]=useState(true);
 useEffect(()=>{setSystemDark(!!window.matchMedia?.('(prefers-color-scheme: dark)').matches);},[]);
 const dark=chosenDark ?? (!loadScreen || systemDark);
 const [savedLoad,setSavedLoad]=useState(null);
 useEffect(()=>{
   if (!company) return;
   const params=new URL(window.location.href).searchParams;
   if(params.get('company')==='1')setTab('company');
   const value=params.get('podInvoice');
   if (value && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) {
     setPodLoadId(value);
     setTab('company');
   }
 },[company,session.user.id]);
 function clearPodLoad(){
   if (!podLoadId) return;
   setPodLoadId(null);
   const url=new URL(window.location.href);
   url.searchParams.delete('podInvoice');
   window.history.replaceState(window.history.state,'',url);
 }
 const profile=useRef(null);
 const tabScroll=useRef(null);
 const [DemoDriver,setDemoDriver]=useState(null);
 const [demoState,setDemoState]=useState('');
 async function openDemo(){
   if(demoState==='opening')return;
   setDemoState('opening');
   try{
     const {default:Demo}=await import('./DemoDriver.jsx');
     if(!profile.current?.open){setDemoState('');return;}
     profile.current.open=false;
     setDemoDriver(()=>Demo);
     setDemoState('');
   }catch{setDemoState('error');}
 }
 function exitDemo(){
   setDemoDriver(null);
   requestAnimationFrame(()=>profile.current?.querySelector('summary')?.focus({preventScroll:true}));
 }
 const [adminOffice,setAdminOffice]=useState(false);
 async function checkAdminOffice(event){
   if(!event.currentTarget.open || !driverView || company)return;
   try{
     const roles=await rows(arrivalClient.rpc('rr_company_my_offices'));
     setAdminOffice(roles.some(r=>r.role==='admin'));
   }catch{setAdminOffice(false);}
 }
 useEffect(()=>{
   if (!personalLayout) return;
   const dismiss=e=>{if(!profile.current?.open)return;
     if(e.type==='keydown' && e.key==='Escape'){profile.current.open=false;profile.current.querySelector('summary').focus();}
     if(e.type==='pointerdown' && !profile.current.contains(e.target))profile.current.open=false;
   };
   document.addEventListener('pointerdown',dismiss);document.addEventListener('keydown',dismiss);
   return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',dismiss)};
 },[personalLayout]);
 const [noticeTarget,setNoticeTarget]=useState(null);
 const [receipt,setReceipt]=useState(null);
 const [transportFile,setTransportFile]=useState(null);
 const [truckScan,setTruckScan]=useState(null);
 const reload=()=>{arrivalClient.operatorLocalFirst?.invalidate();setRefresh(n=>n+1);};
 function scrollToStart(){
   if(tabScroll.current) tabScroll.current.scrollTop=0;
   window.scrollTo(0,0);
 }
 function selectTab(key){
   setDirectInvoice(null);
   setSavedLoad(null);
   clearPodLoad();
   if (profile.current) profile.current.open=false;
   setTab(key);
   scrollToStart();
 }
 function openSavedLoad(row){
   if(!(own||driverView)||row.operatorId!==operator.id||row.userId!==session.user.id)return;
   selectTab('load');
   setSavedLoad({operatorId:operator.id,userId:session.user.id,loadId:row.loadId});
 }
 const noticeWorkspace = openNotice && operators.find(o=>o.id===openNotice.operatorId);
 const ownerInbox = own && tab!=='company';
 const workspaceFeedTarget = (driverView || (driverPreview && tab!=='company') || ownerInbox) && noticeWorkspace?.id===operator.id;
 const carrierFeedTarget = !workspaceFeedTarget && tab==='company' && company && noticeWorkspace?.workspace_kind==='carrier' && noticeWorkspace.carrier_user_id===session.user.id;
 const initials=(operator.driver_name || operator.company_name || 'Profile').trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
 const inCompany=tab==='company'&&company;
 const tabFrame=personalLayout&&!inCompany;
 const driverNavigation = <>
 <header className={inCompany?css.topRow+' '+inboxStyle.mailTop:css.topRow}>
   <div><h1 className={css.wordmark}>{inCompany?'MyLoad · Inbox':'MyLoad'}</h1>
     {driverPreview && tab!=='company' && <small>Viewing {operator.driver_name || operator.company_name}</small>}
   </div>
   {inCompany&&<InboxRefresh onRefresh={reload}/>}
   <details className={css.profile} ref={profile} onToggle={checkAdminOffice} style={{'--driver-initials':JSON.stringify(initials)}}><summary aria-label="Profile">Profile</summary>
     <div className={css.profileMenu}><strong>{operator.driver_name}</strong><small>{operator.company_name}</small>
       <button type="button" aria-label="Training Demo" aria-haspopup="dialog" className={css.demoEntry} onClick={openDemo} disabled={demoState==='opening'}>
         <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
           <path d="m2 9 10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5M22 9v7"/>
         </svg>
         <span>Training Demo<small>{demoState==='opening'?'Opening…':'Test scanner · Pickup & delivery'}</small></span>
       </button>
       {demoState==='error' && <small role="alert">Could not open the demo. Check your connection and try again.</small>}
       {workspacePicker}
       {own && <DriverPhoneAlertSettings operatorId={operator.id} detentionOnly/>}
       <button type="button" onClick={()=>setDark(!dark)}>{dark?'Light mode':'Dark mode'}</button>
       <button type="button" onClick={reload}>Refresh</button>
       {offlineStatus?.ready&&<small>App ready on this phone</small>}
       {driverView && <DriverLoadAlerts key={operator.id} operatorId={operator.id} onRefresh={reload} noticeTarget={noticeTarget}/>}
       {company&&<button type="button" onClick={()=>selectTab('company')}>Company control</button>}
       {driverView&&adminOffice&&<a href="/operator?company=1">Company control</a>}
       {driverView && session.user.email && <DriverPassword key={session.user.id} email={session.user.email} />}
       <button type="button" onClick={onSignOut}>Sign out</button>
     </div>
   </details>
 </header>
 {(driverView || (driverPreview && tab!=='company')) && <>
   <div ref={setNoticeTarget} />
   <DriverNotices key={operator.id} operatorId={operator.id} alertsOnly={tab!=='docs'} hideWhenEmpty={tab==='pay'||tab==='load'} driverPreview={driverPreview} openNotice={workspaceFeedTarget ? openNotice : null} onNoticeOpened={onNoticeOpened}/>
 </>}
 </>;

 return <OperatorOfflineContext.Provider value={offlineScope}><PendingArrivalProvider enabled={own || driverView} client={arrivalClient} operatorId={operator.id} userId={session.user.id}>{!personalLayout && workspacePicker}<section className={(personalLayout ? css.shell+' '+css.driverShell : css.shell)+(inCompany?' '+inboxStyle.canvas:'')} data-load-screen={loadScreen || undefined} data-driver-portal={personalLayout || undefined} data-tab-frame={tabFrame||undefined} data-operator-update-pending={transportFile ? 'true' : undefined} data-operator-passive-view={Boolean(personalLayout && (tab === 'load' || tab === 'pay'))} data-theme={dark?'dark':'light'}>
 <div className={css.tabScroll} data-tab-scroll={tabFrame||undefined} data-reading-surface={tabFrame||undefined} ref={tabScroll}>
 {personalLayout ? driverNavigation : <>
 <header className={css.hero}><div><small>{operator.driver_name}</small><h1>{operator.company_name}</h1></div><button type="button" aria-pressed={dark} onClick={()=>setDark(!dark)}>{dark?'Light mode':'Dark mode'}</button></header>
 <nav className={css.tabs} aria-label="Operator tabs" data-operator-navigation>{[['load','LOAD'],['pay','PAY'],['docs','DOCS'],['truck','TRUCK']].map(([key,label])=><button key={key} aria-pressed={tab===key} type="button" onClick={()=>{clearPodLoad();setTab(key)}}>{label}</button>)}</nav>
 {company&&<button className={css.companySwitch} type="button" aria-pressed={tab==='company'} onClick={()=>{clearPodLoad();setTab('company')}}>Company control</button>}
 </>}
 {ownerInbox && <DriverNotices key={operator.id} operatorId={operator.id} publish hideWhenEmpty={tab==='pay'}
   openNotice={workspaceFeedTarget ? openNotice : null} onNoticeOpened={onNoticeOpened}/>}
 {noticeWorkspace && !workspaceFeedTarget && !carrierFeedTarget && <aside className={css.targetedNotice} aria-label={'Notice for '+noticeWorkspace.company_name}>
   <div><strong>{noticeWorkspace.company_name}</strong><button type="button" onClick={onDismissNotice}>Close notice</button></div>
   <DriverNotices key={noticeWorkspace.id} operatorId={noticeWorkspace.id} driverPreview={noticeWorkspace.workspace_kind==='leased' && noticeWorkspace.driver_user_id!==session.user.id} openNotice={openNotice} onNoticeOpened={onNoticeOpened}/>
 </aside>}
 <div className={css.content}>{!personalLayout&&<div className={css.bar}><small>{tab==='company'?'Private carrier controls':operator.company_name}</small><button type="button" onClick={reload}>Refresh</button></div>}
 {company && inCompany && <DispatchWarnings key={session.user.id} client={arrivalClient.networkClient||arrivalClient} operators={operators} owner={session.user.id} onSnapshot={setDispatchSnapshot}/>}
 {typeof saveStatus==='function'?saveStatus(openSavedLoad,tab==='load',{driverView,docs:tab==='docs',refresh}):saveStatus}
 <PendingArrivalStatus/>
 {receipt && <aside className={css.podReceipt} aria-label="POD upload receipt">
   <div role="status"><strong>{receipt.message}</strong><small>Load #{receipt.loadNumber} · {receipt.fileName}</small></div>
   <button type="button" aria-label="Dismiss upload receipt" onClick={() => setReceipt(null)}>Close</button>
 </aside>}
 {tab==='load'&&(own&&directInvoice?.operatorId===operator.id?<section className={css.stack} aria-label="Invoice review">
   <button type="button" onClick={()=>{setDirectInvoice(null);scrollToStart();}}>‹ Completed loads</button>
   <CarrierPodInvoiceInbox key={directInvoice.loadId} loadId={directInvoice.loadId} operatorId={operator.id} refresh={refresh} done={reload}/>
 </section>:<EmptyFromProvider key={session.user.id+':'+operator.id} operatorId={operator.id} refresh={refresh}><Loads transportFile={transportFile} onFilePicked={()=>setTransportFile(null)} operator={operator} driverView={driverView} driverPreview={driverPreview} personalLayout={personalLayout} refresh={refresh} done={received=>{setReceipt(received);reload()}}
   savedLoad={savedLoad?.userId===session.user.id?savedLoad:null} onCloseSavedLoad={()=>selectTab('load')}
   onOpenInvoice={own?loadId=>{setDirectInvoice({operatorId:operator.id,loadId});scrollToStart();}:undefined}/></EmptyFromProvider>)}
 {company && driverPreview && tab==='load' && <DispatchWarnings key={operator.id} client={arrivalClient.networkClient||arrivalClient} operators={[operator]} owner={session.user.id}/>}
 {own && tab==='load' && directInvoice?.operatorId!==operator.id && <LegacyHistory key={session.user.id+':'+operator.id} accountId={session.user.id} operatorId={operator.id} refresh={refresh}/>}
 {tab==='pay'&&(own?<OwnPay key={session.user.id+':'+operator.id} viewerId={session.user.id} operator={operator} refresh={refresh}/>:<DriverPay key={session.user.id+':'+operator.id} viewerId={session.user.id} operator={operator} refresh={refresh} driverPreview={driverPreview}/>)}
 {tab==='docs' && (driverView || driverPreview ? <>
   <OperatorWallet operatorId={operator.id} refresh={refresh} portal/>
   {driverPreview ? <section className={css.panel}><div className={css.detail}><h2>DOT inspection</h2><p>The offline inspection pack is on the driver’s device.</p></div></section>
     : <ExistingDotOffline operator={operator} userId={session.user.id} refresh={refresh} walletShown/>}
 </> : <><ExistingDotOffline operator={operator} userId={session.user.id} refresh={refresh}/><OperatorWallet operatorId={operator.id} refresh={refresh}/></>)}
 {tab!=='truck' && truckScan && <aside className={css.podReceipt} aria-label="Maintenance receipt">
   <div role="status">{truckScan.phase==='saved' ? truckScan.message : truckScan.phase==='reading' ? 'Reading receipt…' :
     truckScan.phase==='saving' ? 'Saving receipt…' : 'Maintenance receipt needs your attention.'}</div>
   <button type="button" onClick={()=>selectTab('truck')}>View receipt</button>
   {truckScan.phase==='saved'&&<button type="button" onClick={()=>setTruckScan(null)}>Dismiss</button>}
 </aside>}
 {(tab==='truck'||truckScan)&&<div hidden={tab!=='truck'}><TruckTools operator={operator} refresh={refresh} done={reload} driverPreview={driverPreview} onScanStatus={setTruckScan}
   onChooseLoad={file=>{setTransportFile(file);selectTab('load')}}/></div>}
 {tab==='company'&&company&&<CarrierControl embedded={personalLayout} ownerId={session.user.id} canManageTeam canIssueActivationCodes operators={operators.filter(o=>o.carrier_user_id===session.user.id)} refresh={refresh} done={reload} podLoadId={podLoadId} onClearPodLoad={clearPodLoad}
   dispatchSnapshot={dispatchSnapshot} openNotice={carrierFeedTarget ? openNotice : null} onNoticeOpened={onNoticeOpened}/>}
 </div>
 </div>
 {personalLayout && <nav className={css.bottomTabs} aria-label="Operator tabs" data-operator-navigation>
   {driverTabs.map(({key,label,icon})=><button key={key} type="button" aria-pressed={tab===key} onClick={()=>selectTab(key)}>
     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{icon}</svg>
     <span>{label}</span>
   </button>)}
 </nav>}
 {DemoDriver && <DemoDriver key={operator.id} onExit={exitDemo}
   officeClient={company && !driverView && session.user.email?.toLowerCase()==='nartaexpress@hotmail.com' ? arrivalClient : null}/>}
 </section></PendingArrivalProvider></OperatorOfflineContext.Provider>;
}
