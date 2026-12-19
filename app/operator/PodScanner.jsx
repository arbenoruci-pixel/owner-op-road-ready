'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import CameraAdapterV3 from '../../source/src/modules/scan/v3/CameraAdapterV3.jsx';
import ReviewScreenV3 from '../../source/src/modules/scan/v3/ReviewScreenV3.jsx';
import {scannerEngineV3} from '../../source/src/modules/scan/v3/ScannerEngineV3.js';
import {finalizePodCrop, findPodEdges, preparePodCrop, processPodPage} from './podPageClient.js';
import {createPageFeedback} from './scannerAdaptation.js';
import {createScanCameraSession} from './scanCameraSession.js';
import {captureModelBucket, findLiveDocumentCorners, findLivePageCorners, releaseLivePageCorners} from './liveDocCorners.js';
import {MAX_PHOTO_PAGES, MAX_POD_PHOTO_PAGES, MAX_POD_SOURCE_BYTES, PHOTO_ACCEPT, normalizeScanFile, validateSelection} from '../../scripts/v110328/scanIntake.js';
import {buildPodScanPdf} from './podScanPdf.js';
import {buildPickupScanParts, preparePickupFiles} from './pickupBol.js';
import {rememberReceiptPhotos,rememberReceiptPhotoSource} from './maintenanceReceiptPhotos.js';
import {prepareReviewedPod, uploadReviewedPod} from './podUpload.js';
import {stopDocumentStore} from './pendingStopDocuments.js';
import {scannerIntake,readScannerCaptureMode,rememberScannerCaptureMode,restoredScannerDraft,scannerPageWarnings} from './scannerReview.js';
import {scannerLaunchVisible} from './scannerLaunchVisibility.js';
import css from './podScanner.module.css';

export async function prepareReceiptImage(file) {
  const {result,corners,rotation} = await processPodPage(file, 'photo-intake', null, 'maintenance');
  if (result.metadata.captureManifest.boundary.needsReview) return file;
  rememberReceiptPhotoSource(result.displayFile, {original:file,corners,rotation,allowFull:true});
  return result.displayFile;
}

export {receiptSourcePixels} from './podPageRenderer.js';

function ScanIcon({name}) {
  const paths = {
    camera: <><path d="M3 7h4l1.8-3h6.4L17 7h4v13H3z"/><circle cx="12" cy="13" r="3.4"/></>,
    gallery: <><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.2"/><path d="m4 18 5-5 3 3 4-5 5 6"/></>,
    frame: <><path d="M5 8V4h4m6 0h4v4m0 8v4h-4m-6 0H5v-4"/><path d="M9 9h6m-6 3h6m-6 3h4"/></>,
  };
  return <svg aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">{paths[name]}</svg>;
}

function PagePhoto({file, alt = ''}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url ? <img src={url} alt={alt}/> : null;
}

function PageZoom({current, documentLabel, selected, training}) {
  const [original,setOriginal]=useState(false);
  return <>
    {training && <div className={css.compare} role="group" aria-label="Compare this page">
      <button type="button" aria-pressed={!original} onClick={()=>setOriginal(false)}>Scan</button>
      <button type="button" aria-pressed={original} onClick={()=>setOriginal(true)}>Original</button>
    </div>}
    <div className={css.zoom} tabIndex={0} aria-label="Enlarged page, scroll to inspect">
      <PagePhoto file={original?current.original:current.preview} alt={(original?'Original ':'Enlarged ') + documentLabel + ' page ' + (selected + 1)}/>
    </div>
  </>;
}

function checkPage(page) {
  return Boolean(page.needsReview || page.partialPage || page.hasSuggestedCrop || page.smallPrintReview || page.issue);
}

function scannedPage(original, result, corners, rotation, smallPrintReview) {
  const manifest = result.metadata.captureManifest;
  const {captureGeometry, suggestedCorners} = manifest.boundary;
  return {
    original, preview: result.displayFile, width: manifest.perspective.width, height: manifest.perspective.height,
    corners, rotation, needsReview: Boolean(manifest.boundary.needsReview),
    hasSuggestedCrop: suggestedCorners?.length === 4 &&
      ['docaligner-review', 'paper-contour-review', 'partial-page-review'].includes(captureGeometry),
    partialPage: captureGeometry === 'partial-page-review',
    suggestedCorners, smallPrintReview: Boolean(smallPrintReview),
    softPrint: Boolean(result.metadata.softPrint),
    issue: result.metadata.softPrint ? 'Fine print looks blurred. Retake this page in better light.' :
      result.metadata.documentQualityV11036?.issues?.[0] || '',
  };
}

export default function PodScanner({onCancel, onUpload, onChooseFile, loadLabel, purpose = 'pod', continuousBol = false, brokerRecipient = '', draftScope = null, training = false}) {
  const receipt = purpose === 'maintenance';
  // Practice uses the same capture and review controls without a durable draft or a saved mode.
  const recoverable = !training && Boolean(draftScope) && !receipt;
  const assisted = recoverable || (training && !receipt);
  const [feedback]=useState(()=>createPageFeedback());
  const [captureMode,setCaptureMode] = useState(()=>training?'auto':readScannerCaptureMode());
  const [draftReady,setDraftReady] = useState(!recoverable);
  const [draftState,setDraftState] = useState(recoverable?'loading':'off');
  const [draftError,setDraftError] = useState('');
  const [recoveryRevision,setRecoveryRevision] = useState(0);
  const draftClosing = useRef(false), draftSequence = useRef(0);
  const bol = purpose === 'bol';
  const cameraSession = useMemo(() => bol || purpose === 'pod' ? createScanCameraSession() : null,
    [purpose, training, draftScope?.userId, draftScope?.operatorId, draftScope?.loadId, draftScope?.stopKey]);
  const continuous = bol && continuousBol;
  const continuousPod = purpose === 'pod' && continuousBol && assisted;
  const pageLimit = receipt || bol ? MAX_PHOTO_PAGES : MAX_POD_PHOTO_PAGES;
  const selectionLimits = receipt ? undefined : {maxPages: pageLimit, maxBytes: MAX_POD_SOURCE_BYTES};
  const documentLabel = receipt ? 'receipt' : bol ? 'BOL' : 'POD';
  const scanLabel = receipt ? 'Receipt scanner' : documentLabel + ' scanner';
  const submitStatus = training ? 'Saving practice scan…' : receipt ? 'Preparing receipt…' : bol ? 'Saving BOL…' : 'Uploading POD…';
  const dialog = useRef(null);
  const photos = useRef(null);
  const pageOptions = useRef(null);
  const mounted = useRef(true);
  const working = useRef(false);
  const submitting = useRef(false);
  const reviewedPdf = useRef(null);
  const uploadBatch = useRef(null), uploadBatchPages = useRef(null);
  const acknowledgedUpload = useRef(false), acknowledgedContinue = useRef(false);
  const [serverAcked,setServerAcked] = useState(false);
  const lastReceiptScene = useRef(null);
  const [pages, setPages] = useState([]);
  const [selected, setSelected] = useState(0);
  // Keep the remaining File handles, never all decoded pages, on the phone.
  const [waiting, setWaiting] = useState([]);
  const [failedIndex, setFailedIndex] = useState(null);
  const hasWaiting = waiting.length > 0;
  const failedPhoto = waiting[failedIndex];
  const [replaceIndex, setReplaceIndex] = useState(null);
  const [view, setView] = useState(recoverable?'recovery':'camera');
  const [crop, setCrop] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const current = pages[selected];
  const replacing = replaceIndex !== null;

  async function persistDraft(nextPages=pages,nextWaiting=waiting,nextSelected=selected,nextFailed=failedIndex,nextReplace=replaceIndex) {
    if (!recoverable || draftClosing.current) return;
    if (uploadBatch.current && uploadBatchPages.current!==nextPages) {uploadBatch.current=null;uploadBatchPages.current=null;}
    const sequence=++draftSequence.current;
    if (mounted.current) {setDraftState('saving');setDraftError('');}
    try {
      if (nextPages.length || nextWaiting.length) await stopDocumentStore.saveDraft(draftScope,{
        pages:nextPages,waiting:nextWaiting,selected:nextSelected,failedIndex:nextFailed,replaceIndex:nextReplace,uploadBatch:uploadBatch.current,
      });
      else await stopDocumentStore.removeDraft(draftScope);
      if (mounted.current && sequence===draftSequence.current) setDraftState('saved');
    } catch (cause) {
      if (mounted.current && sequence===draftSequence.current) {
        setDraftState('error');setDraftError(cause.message || 'This scan could not be saved on this phone. Keep the scanner open and retry.');
      }
      throw cause;
    }
  }

  useEffect(()=>{
    if (!recoverable) return;
    let active=true;
    setDraftReady(false);setDraftState('loading');setDraftError('');
    void stopDocumentStore.readDraft(draftScope).then(value=>{
      if (!active) return;
      const recovered=restoredScannerDraft(value);
      if (recovered) {
        setPages(recovered.pages);setWaiting(recovered.waiting);setSelected(recovered.selected);
        if (recovered.uploadBatch) {
          uploadBatch.current=recovered.uploadBatch;uploadBatchPages.current=recovered.pages;
          reviewedPdf.current=continuous ? {pages:recovered.pages,parts:recovered.uploadBatch.parts} :
            {pages:recovered.pages,ready:true,promise:Promise.resolve(recovered.uploadBatch.parts[0].file)};
        }
        setFailedIndex(recovered.failedIndex);setReplaceIndex(recovered.replaceIndex);
        setView(recovered.pages.length || recovered.waiting.length ? 'pages' : 'camera');
      } else setView('camera');
      setDraftReady(true);setDraftState('saved');
    }).catch(cause=>{if(active){setDraftState('error');setDraftError(cause.message || 'Could not recover this scan. Try again.');setView('recovery');}});
    return()=>{active=false;};
  },[recoveryRevision]);

  useEffect(()=>{
    if (!recoverable || !draftReady || busy || working.current || acknowledgedUpload.current || draftClosing.current) return;
    void persistDraft().catch(()=>{});
  },[pages,waiting,selected,failedIndex,replaceIndex,busy,draftReady]);

  async function keepForLater() {
    if (working.current) return;
    await run('Saving scan on this phone…',async()=>{
      await persistDraft();
      draftClosing.current=true;
      onCancel();
    });
  }

  async function discardDraft() {
    if (!recoverable) {onCancel();return;}
    await run('Removing this unfinished scan…',async()=>{
      draftClosing.current=true;
      try {await stopDocumentStore.discardDraft(draftScope);onCancel();}
      catch (cause) {draftClosing.current=false;throw cause;}
    });
  }

  useEffect(() => {
    if(view==='camera')return ()=>releaseLivePageCorners(!receipt && !training);
  },[view,receipt,training]);
  useEffect(()=>()=>releaseLivePageCorners(),[]);
  useEffect(() => () => cameraSession?.release(), [cameraSession]);
  useEffect(() => {
    if (view !== 'camera' && (view !== 'pages' || !current || busy || error || hasWaiting)) cameraSession?.release();
  }, [cameraSession, view, current, busy, error, hasWaiting]);

  useEffect(() => {
    mounted.current = true;
    const element = dialog.current;
    if (!scannerLaunchVisible(element?.parentElement)) {
      // Do not persist or discard here: recovery may still be reading its bytes.
      // Let the caller unmount while retaining its existing saved-page notice.
      draftClosing.current = true;
      mounted.current = false;
      onCancel();
      return;
    }
    element.showModal();
    return () => { mounted.current = false; element.close(); };
  }, []);

  // Prepare only local bytes while the driver reviews the POD. Upload still
  // requires the tap, and a changed page order or crop gets a fresh PDF.
  useEffect(() => {
    if (purpose !== 'pod' || view !== 'pages' || !pages.length) return;
    const timer = setTimeout(() => {
      void prepareReviewedPod(reviewedPdf, pages, signal => buildPodScanPdf(pages, loadLabel, purpose, signal)).catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      if (!submitting.current && reviewedPdf.current?.pages === pages && !reviewedPdf.current.ready) {
        reviewedPdf.current.controller?.abort();
        reviewedPdf.current = null;
      }
    };
  }, [pages, loadLabel, purpose, view]);

  async function run(message, action) {
    if (working.current) return false;
    working.current = true;
    setBusy(message);
    setError('');
    try { await action(); return true; }
    catch (cause) { if (mounted.current) setError(cause.message || 'This page could not be prepared. Try another photo.'); return false; }
    finally { working.current = false; if (mounted.current) setBusy(''); }
  }

  function leave() {
    if (submitting.current) return;
    if (serverAcked) return onCancel();
    if (working.current) {
      if (recoverable) {setError('Wait for the current page to finish. Its recovery copy stays on this phone.');return;}
      if (window.confirm('Discard this scan and close?')) onCancel();
      return;
    }
    if (view === 'recovery') return onCancel();
    if (view === 'contact') return setView('pages');
    if (view === 'discard') return setView('pages');
    if (view === 'import') {
      setView(pages.length && !replacing ? 'pages' : 'camera');
      return;
    }
    if (view === 'camera' && !pages.length) return onCancel();
    if (view === 'camera') { setReplaceIndex(null); return setView('pages'); }
    if (view === 'crop' || view === 'zoom') {
      setCrop(null);
      setError('');
      return setView('pages');
    }
    if (pages.length || hasWaiting) setView('discard');
    else onCancel();
  }

  function openCamera(retake = false) {
    if (retake) cameraSession?.release();
    setError('');
    setReplaceIndex(retake ? selected : null);
    setView('camera');
  }

  async function addPhotos(files, source, capture = null, cameraScene = null, base = pages) {
    if (!files.length || working.current) return false;
    const importing = (continuous || continuousPod) && source === 'photo-intake' && !replacing;
    const {batch,pending,remaining} = scannerIntake(files,{pages:base,waiting,failedIndex,replaceIndex,
      importing,continuousPod,pageLimit,maxBytes:MAX_POD_SOURCE_BYTES});
    if (importing && !batch.length && base.length) {
      setWaiting(files);setFailedIndex(null);setView('pages');setError('');
      return true;
    }
    let index = 0;
    // Keep the shutter confirmation visible until the new page is ready to review.
    const guidedShot = source === 'camera' && capture?.method === 'live-page-frame';
    const bucket=guidedShot && recoverable ? captureModelBucket(capture) : null;
    if (!guidedShot) setView('pages');
    const addedToScan = await run('Preparing page…', async () => {
      if (recoverable) {
        // Commit original bytes before image processing or camera navigation.
        setWaiting(pending);setFailedIndex(0);
        try {await persistDraft(base,pending,selected,0,replaceIndex);} catch { /* Keep bytes in memory and show the failed recovery-copy status. */ }
      }
      const incoming = [];
      for (const [i,file] of batch.entries()) {
        index = i;
        // Bound decoded work for each review without rejecting the entire selection.
        const large = continuous && file.size > MAX_POD_SOURCE_BYTES / pageLimit && file.type.startsWith('image/');
        const photo = await normalizeScanFile(large ? (await preparePickupFiles(file))[0] : file);
        if (!photo.type.startsWith('image/')) throw new Error('Choose a photo here. To attach an existing PDF, close the scanner and choose a file.');
        incoming.push(photo);
      }
      validateSelection(base.filter((_, i) => i !== replaceIndex).map(page => page.original), incoming, selectionLimits);
      const added = [];
      for (const [i,photo] of incoming.entries()) {
        index = i;
        if (!mounted.current) return;
        setBusy(incoming.length > 1 ? 'Preparing photo ' + (added.length + 1) + ' of ' + incoming.length + '…' : 'Preparing page…');
        let processed;
        try { processed = await processPodPage(photo, source, capture, purpose); }
        catch { throw new Error('This photo could not be opened. Try a JPG or PNG, or take another photo.'); }
        added.push(scannedPage(photo, processed.result, processed.corners, processed.rotation, capture?.smallPrintReview));
      }
      if (!mounted.current) return;
      const next = base.slice();
      const at = replacing ? replaceIndex : next.length;
      next.splice(at, replacing ? 1 : 0, ...added);
      const reviewAt = at + Math.max(0, added.findIndex(page=>page.softPrint));
      if (recoverable) {
        try {await persistDraft(next,remaining,reviewAt,null,null);} catch { /* Originals remain in the current scanner if phone storage fails. */ }
      }
      if (replacing) feedback.review(base[at],false);
      if (added.length===1) feedback.track(added[0],bucket);
      if(receipt)lastReceiptScene.current = cameraScene;
      setPages(next);
      setSelected(reviewAt);
      setReplaceIndex(null);
    });
    if ((importing || recoverable || replacing) && mounted.current) {
      setWaiting(addedToScan ? remaining : pending);
      setFailedIndex(addedToScan ? null : index);
    }
    if (guidedShot && mounted.current) {
      if (addedToScan && base.length + (replacing ? 0 : 1) < pageLimit) cameraSession?.prepareReview();
      setView('pages');
    }
    return addedToScan && mounted.current;
  }

  function changed(event, source) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    void addPhotos(files, source);
  }

  function skipFailed() {
    const remaining = waiting.filter((_,i)=>i!==failedIndex);
    setFailedIndex(null);
    setError('');
    setWaiting(remaining);
    if (replacing) {setReplaceIndex(null);return;}
    if (remaining.length) void addPhotos(remaining, 'photo-intake');
  }

  function removePage() {
    if (pages.length===1 && hasWaiting) {
      setPages([]); setSelected(0);
      void addPhotos(waiting, 'photo-intake', null, null, []);
      return;
    }
    lastReceiptScene.current = null;
    setPages(pages.filter((_, i) => i !== selected));
    setSelected(Math.max(0, Math.min(selected, pages.length - 2)));
    setReplaceIndex(null);
    setError('');
  }

  function moveSelected(by) {
    const next = pages.slice();
    const destination = selected + by;
    if (destination < 0 || destination >= next.length) return;
    [next[selected], next[destination]] = [next[destination], next[selected]];
    setPages(next);
    setSelected(destination);
  }

  function adjust() {
    void run('Opening page edges…', async () => {
      const session = await preparePodCrop(current.original, current.rotation, current.corners, current.suggestedCorners);
      if (!mounted.current) return;
      setCrop(session);
      setView('crop');
    });
  }

  function applyCorners(corners, session = crop) {
    void run('Applying page edges…', async () => {
      const result = await finalizePodCrop(session, corners, purpose);
      if (!mounted.current) return;
      const corrected = scannedPage(current.original, result, corners, session.rotation, current.smallPrintReview);
      if (current.corners?.some((p,i)=>Math.hypot(p.x-corners[i].x,p.y-corners[i].y)>.015)) {
        feedback.review(current,false);
      }
      setPages(pages.map((page, i) => i === selected ? corrected : page));
      setCrop(null);
      setView('pages');
    });
  }

  async function savePickupBatch(keepScanning) {
    if (reviewedPdf.current?.pages !== pages) {
      reviewedPdf.current = {pages, parts:(await buildPickupScanParts(pages,loadLabel,buildPodScanPdf)).map(part=>({...part,id:crypto.randomUUID()}))};
    }
    const batch = reviewedPdf.current;
    if (recoverable) {
      uploadBatch.current={kind:purpose,parts:batch.parts};uploadBatchPages.current=batch.pages;
      // Persist the exact rendered PDF and request ID before the server can accept it.
      await persistDraft(batch.pages,waiting,selected,failedIndex,null);
    }
    while (mounted.current && batch.parts.length) {
      const part = batch.parts[0];
      await onUpload(part.file,keepScanning || batch.parts.length > 1,recoverable?{scannerManagedClose:true,requestId:part.id,onRequestIdChanged:async nextId=>{part.id=nextId;await persistDraft(batch.pages,waiting,selected,failedIndex,null);}}:undefined);
      batch.parts.shift();
      batch.pages = batch.pages.slice(part.count);
      if (mounted.current) {setPages(batch.pages);setSelected(0);}
      if (recoverable && !batch.parts.length) {acknowledgedUpload.current=true;setServerAcked(true);}
      if (recoverable) {
        uploadBatch.current=batch.parts.length?{kind:purpose,parts:batch.parts}:null;uploadBatchPages.current=batch.pages;
        await persistDraft(batch.pages,waiting,0,failedIndex,null);
      }
      // Preserve exact bytes for retry and remove only acknowledged pages.
    }
  }

  async function upload(continueScanning = false) {
    if (working.current) return;
    cameraSession?.release();
    submitting.current = true;
    acknowledgedContinue.current=continueScanning;
    try {
      const saved = await run(submitStatus, async () => {
        if (!acknowledgedUpload.current) {
        if (continuous) await savePickupBatch(continueScanning);
        else await uploadReviewedPod(
        reviewedPdf, pages, signal => buildPodScanPdf(pages, loadLabel, purpose, signal),
        async file => {
          if (!mounted.current) return;
          if (receipt) rememberReceiptPhotos(file, pages.map(page => {
            rememberReceiptPhotoSource(page.preview,page);
            return page.preview;
          }));
          let options;
          if (recoverable) {
            if (!uploadBatch.current || uploadBatchPages.current!==pages) {
              uploadBatch.current={kind:purpose,parts:[{id:crypto.randomUUID(),file,count:pages.length}]};uploadBatchPages.current=pages;
            }
            await persistDraft();
            options={scannerManagedClose:true,requestId:uploadBatch.current.parts[0].id,onRequestIdChanged:async nextId=>{
              uploadBatch.current.parts[0].id=nextId;await persistDraft();
            }};
          }
          return bol ? onUpload(file,continueScanning,options) : assisted ? onUpload(file,continuousPod && continueScanning,options) : onUpload(file);
        },
        );
        if (recoverable) {acknowledgedUpload.current=true;setServerAcked(true);}
        }
        if (recoverable) {
          uploadBatch.current=null;uploadBatchPages.current=null;
          await persistDraft([],continueScanning?waiting:[],0,continueScanning?failedIndex:null,null);
        }
      });
      if (saved && recoverable) for (const page of pages) feedback.review(page,true);
      if (saved && recoverable && !continueScanning) {
        draftClosing.current=true;
        onCancel();
        return;
      }
      // Free the last batch only after every page has been acknowledged.
      if (saved && (bol || continuousPod) && continueScanning && mounted.current) {
        acknowledgedUpload.current=false;setServerAcked(false);
        reviewedPdf.current = null;
        lastReceiptScene.current = null;
        setPages([]);
        setSelected(0);
        if (hasWaiting) await addPhotos(waiting, 'photo-intake', null, null, []);
        else openCamera();
      }
    } finally {
      submitting.current = false;
    }
  }

  const review = view === 'pages' && current;
  const uploading = busy === submitStatus;
  const flagged = (assisted || purpose === 'pod' && pages.length > 1)
    ? pages.flatMap((page, i) => checkPage(page) ? [i] : []) : [];
  const nextFlag = flagged.find(i=>i>selected) ?? flagged[0];
  const canAdd = !hasWaiting && pages.length < pageLimit;
  const unsaved = pages.length + waiting.length;
  const reviewNote = [
    current?.partialPage ? 'Part of the page is outside the photo. Retake to include it, or adjust the visible edges.' :
    current?.hasSuggestedCrop ? (receipt ? 'Check that all items and the total fit inside the outline.' : 'Check the outline and signature. The full photo is kept until you use these edges.') :
      current?.needsReview && (receipt ? 'Full photo kept. Check that every item and the total are visible.' : 'Full photo kept. Check the edges and signature.'),
    current?.smallPrintReview && !current?.softPrint ? 'Check small print before using this PDF.' : current?.issue,
  ].filter(Boolean).join(' ');

  return <dialog ref={dialog} className={css.dialog} aria-label={scanLabel}
    onCancel={event => { event.preventDefault(); leave(); }}>
    {view === 'camera' ? <div className={css.cameraStage} data-live-document>
      <CameraAdapterV3 profile="pod" onCancel={leave} assistCapture={!receipt} paperBurst={bol || purpose === 'pod'}
        cameraSession={cameraSession}
        showCaptureMode={assisted} initialCaptureMode={captureMode} holdDurationMs={assisted ? 450 : undefined}
        onCaptureModeChange={mode=>setCaptureMode(training?mode:rememberScannerCaptureMode(mode))}
        previousCameraScene={receipt && pages.length && !replacing ? lastReceiptScene.current : null}
        pageCount={pages.length - (replacing ? 1 : 0)}
        maxPages={pageLimit}
        contextLabel={'Scan ' + documentLabel}
        findLivePageCorners={receipt ? findLiveDocumentCorners : findLivePageCorners}
        onCapture={(file, capture, cameraScene) => addPhotos([file], 'camera', capture, cameraScene)}/>
      <button className={css.importButton} type="button" disabled={Boolean(busy)} onClick={() => setView('import')}>Import</button>
    </div>
    : view === 'crop' && crop ? <ReviewScreenV3 session={crop} processing={Boolean(busy)} status={busy} error={error}
      onRetake={leave} onDone={applyCorners}
      onFindEdges={() => run('Looking for page edges…', async () => {
        const corners = await findPodEdges(crop, purpose);
        if (!corners) throw new Error('Could not find four edges. Drag the handles around the paper.');
        if (mounted.current) setCrop({...crop, corners});
      })}
      onRotate={editorCorners => run('Rotating page…', async () => {
        const rotated = await scannerEngineV3.rotate(Array.isArray(editorCorners) ? {...crop, corners:editorCorners} : crop);
        if (mounted.current) setCrop(rotated);
      })}/>
    : <div className={css.sheet}>
      <header className={css.header}>
        <div><small>{receipt ? 'Maintenance receipt' : loadLabel ? 'Load ' + loadLabel : bol ? 'Bill of lading' : 'Proof of delivery'}</small>
          <h2>{view==='contact' ? 'Review all '+pages.length+' pages' : review ? 'Page ' + (selected + 1) + ' of ' + pages.length : view === 'import' ? (receipt ? 'Import receipt' : 'Import ' + documentLabel) : scanLabel}</h2></div>
        {review && !uploading && !failedPhoto && <details ref={pageOptions} className={css.reviewMenu}>
          <summary>More</summary>
          <div className={css.menuItems} onClick={() => { if (pageOptions.current) pageOptions.current.open = false; }}>
            <button type="button" disabled={Boolean(busy)} onClick={() => setView('zoom')}>Zoom page</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => openCamera(true)}>Retake</button>
            {canAdd && <button type="button" disabled={Boolean(busy)} onClick={() => { cameraSession?.release(); setReplaceIndex(null); photos.current.click(); }}>Add photos</button>}
            {pages.length > 1 && <>
              <button type="button" disabled={Boolean(busy) || selected === 0} onClick={() => moveSelected(-1)}>Move earlier</button>
              <button type="button" disabled={Boolean(busy) || selected === pages.length - 1} onClick={() => moveSelected(1)}>Move later</button>
            </>}
            <button type="button" disabled={Boolean(busy)} onClick={removePage}>Remove page</button>
          </div>
        </details>}
        <button type="button" disabled={uploading || (recoverable && Boolean(busy))} onClick={leave}>{view === 'zoom' || view === 'import' || view==='contact' ? 'Back' : 'Close'}</button>
      </header>
      {view === 'recovery' ? <section className={css.body}>
        <h3>{draftState==='loading'?'Checking for an unfinished scan…':'Your scan needs recovery'}</h3>
        <p role={draftState==='error'?'alert':'status'}>{draftError || 'Saved pages will reopen here.'}</p>
        {draftState==='error' && <button type="button" onClick={()=>setRecoveryRevision(value=>value+1)}>Retry recovery</button>}
      </section> : serverAcked && error ? <section className={css.body}>
        <h3>Documents saved to load</h3>
        <p>The upload is confirmed. The recovery copy on this phone still needs cleanup.</p>
        <p role="alert">{error}</p>
        <button type="button" disabled={Boolean(busy)} className={css.primary} onClick={()=>upload(acknowledgedContinue.current)}>Retry phone cleanup</button>
      </section> : view === 'discard' ? <section className={css.body}>
        <h3>{recoverable?'Keep this scan for later?':'Discard this scan?'}</h3><p>{recoverable ? 'Your '+unsaved+(unsaved===1?' page is':' pages are')+' still awaiting upload.' : 'Your '+(unsaved===1?'page has':'pages have')+' not been attached.'}</p>
        <div className={css.actions}>
          <button type="button" className={css.primary} onClick={() => setView('pages')}>Keep editing</button>
          {recoverable && <button type="button" disabled={Boolean(busy)} onClick={keepForLater}>Save &amp; close</button>}
          <button type="button" disabled={Boolean(busy)} onClick={discardDraft}>Discard scan</button>
        </div>
      </section>
      : view === 'contact' ? <section className={css.contactSheet} aria-label="All scanned pages">
        <p>Check the order, edges, and signature before saving. Tap a page to inspect or retake it.</p>
        <div>{pages.map((page,i)=><button type="button" key={i} onClick={()=>{setSelected(i);setView('pages');}}>
          <PagePhoto file={page.preview} alt={'Page '+(i+1)}/><strong>Page {i+1}</strong>
          <small>{scannerPageWarnings(page).length?'Check scan':'Check readability'}</small>
        </button>)}</div>
        <button type="button" className={css.primary} onClick={()=>setView('pages')}>Return to page review</button>
      </section>
      : view === 'zoom' ? <PageZoom current={current} documentLabel={documentLabel} selected={selected} training={training}/>
      : <>
        <main className={review ? css.reviewBody : css.body}>
          {review ? <section className={css.review} aria-label="Page review">
            {assisted && <div className={css.pageTools}>
              <strong>{pages.length} {pages.length===1?'page':'pages'}</strong>
              <button type="button" disabled={Boolean(busy)} onClick={()=>setView('contact')}>Review all</button>
              <button type="button" disabled={Boolean(busy) || !!failedPhoto} onClick={()=>openCamera(true)}>Retake page {selected+1}</button>
            </div>}
            <button type="button" className={css.paper} disabled={Boolean(busy)} onClick={() => setView('zoom')} aria-label="Enlarge selected page">
              <PagePhoto file={current.preview} alt={'Scanned ' + documentLabel + ' page ' + (selected + 1)}/>
              {current.hasSuggestedCrop && <svg className={css.suggestedOutline} aria-hidden="true" viewBox={'0 0 '+current.width+' '+current.height} preserveAspectRatio="xMidYMid meet">
                <polygon points={current.suggestedCorners.map(p=>(p.x*current.width)+','+(p.y*current.height)).join(' ')} fill="none" stroke="currentColor" strokeWidth="3" vectorEffect="non-scaling-stroke"/>
              </svg>}
            </button>
            {current.hasSuggestedCrop && <button className={css.applySuggestion} type="button" disabled={Boolean(busy)}
              onClick={() => applyCorners(current.suggestedCorners, {originalFile:current.original, rotation:current.rotation})}>
              Use detected edges
            </button>}
            {reviewNote && <p className={current.softPrint?css.error:css.note} role={current.softPrint?'status':undefined}>{reviewNote}</p>}
            {flagged.length > 0 && nextFlag !== selected &&
              <button type="button" className={css.checkPage} disabled={Boolean(busy)}
                onClick={() => { setError(''); setSelected(nextFlag); }}>
                {pages[nextFlag]?.softPrint?'Blurred text · Check page ':'Check page '}{nextFlag + 1}{flagged.length > 1 ? ' · ' + flagged.length + ' pages flagged' : ''}
              </button>}
            {(pages.length > 1 || assisted) && <div className={css.pages} aria-label="Scanned pages">
              {pages.map((page, i) => <button type="button" key={i} data-check={flagged.includes(i)||undefined}
                aria-label={'Select page ' + (i + 1) + (flagged.includes(i) ? ' · Check scan' : '')} aria-pressed={selected === i} disabled={Boolean(busy)} onClick={() => { setError(''); setSelected(i); }}>
                <PagePhoto file={page.preview}/><span>{i + 1}</span>
              </button>)}
            </div>}
          </section> : !busy && (!hasWaiting || (view==='import' && replacing)) && <div className={css.actions}>
            {view !== 'import' && <button type="button" className={css.primary} onClick={() => openCamera()}><ScanIcon name="camera"/>Take photo</button>}
            <button type="button" onClick={() => photos.current.click()}><ScanIcon name="gallery"/>{replacing ? 'Choose a replacement photo' : 'Choose photos'}</button>
            {!pages.length && onChooseFile && <button type="button" onClick={onChooseFile}>Choose an existing file</button>}
          </div>}
          {busy && <p className={css.status} role="status">{busy}</p>}
        </main>
        {recoverable && draftReady && unsaved>0 && <p className={draftState==='error'?css.error:css.draftStatus} role="status">
          {draftState==='error' ? draftError : draftState==='saving' ? 'Saving recovery copy on this phone…' : 'Saved on this phone · upload to share with the office'}
          {draftState==='error' && <button type="button" disabled={Boolean(busy)} onClick={()=>void persistDraft().catch(()=>{})}>Retry phone save</button>}
        </p>}
        {error && <p className={css.error} role="alert">{error}</p>}
        {failedPhoto && !busy && <>
          <p className={css.note}>{failedPhoto.name} · {replacing ? 'Retake of page '+(replaceIndex+1) : waiting.length+' waiting'}</p>
          <footer className={css.footer}>
            <button type="button" onClick={skipFailed}>{replacing?'Keep original':'Skip this photo'}</button>
            <button type="button" className={css.primary} onClick={()=>addPhotos(waiting, 'photo-intake')}>{replacing?'Retry retake':'Retry import'}</button>
          </footer>
        </>}
        {!failedPhoto && hasWaiting && !busy && <p className={css.note}>{waiting.length} more {waiting.length===1?'page':'pages'} waiting for review.{continuousPod?' Save this PDF to review the next one.':''}</p>}
        {review && !failedPhoto && !hasWaiting && !receipt && brokerRecipient &&
          <p className={css.note} style={{overflowWrap:'anywhere'}}>Email {documentLabel} to <strong>{brokerRecipient}</strong></p>}
        {review && !failedPhoto && <footer className={css.footer}>
          <button type="button" disabled={Boolean(busy)} onClick={adjust}><ScanIcon name="frame"/>Adjust edges</button>
          {canAdd && <button type="button" className={assisted?undefined:css.primary} disabled={Boolean(busy)} onClick={() => openCamera()}><ScanIcon name="camera"/>Add more</button>}
          {hasWaiting && <button type="button" className={css.primary} disabled={Boolean(busy)} onClick={()=>upload(true)}>Save &amp; review next</button>}
          {(bol || continuousPod) && !canAdd && !hasWaiting && <button type="button" disabled={Boolean(busy)} onClick={() => upload(true)}>Save &amp; scan more</button>}
          {!hasWaiting && <button type="button" disabled={Boolean(busy)} className={assisted || !canAdd || brokerRecipient ? css.primary : undefined} onClick={() => upload()}>{training ? (uploading ? 'Saving…' : 'Save '+documentLabel) : receipt ? (uploading ? 'Preparing…' : 'Use receipt') : brokerRecipient ? (uploading ? 'Uploading…' : 'Upload & email broker') : bol ? (uploading ? 'Saving…' : 'Save BOL') : (uploading ? 'Uploading…' : 'Upload POD')}</button>}
        </footer>}
      </>}
    </div>}
    <input type="file" ref={photos} accept={PHOTO_ACCEPT} multiple={!replacing} hidden aria-label={receipt ? 'Receipt page photos' : documentLabel + ' page photos'} onChange={e => changed(e, 'photo-intake')}/>
  </dialog>;
}
