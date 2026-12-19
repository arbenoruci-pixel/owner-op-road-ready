'use client';
import React,{useEffect,useRef,useState} from 'react';
import {trackBoundary} from './documentBoundaryV110329.js';
import {canvasToFileV3} from './imageUtilsV3.js';
import {prepareDocumentCamera,sharperVideoExposure,takeDocumentStill,selectPaperExposure} from './documentStill.js';
import {captureRank,sameCapturePage,canAutoDeliver} from './captureQualityV1104101.js';
import {updateCaptureWindow,LIVE_ANALYSIS_INTERVAL_MS} from './captureWindowV110331.js';
import {lockCapturedPage,observePageTransition} from './pageTransitionV110333.js';
import {bindCapture} from './captureGeometryV1104110.js';
import {guidedPageIsSharp, watchLivePage} from './livePagePreview.js';
import {assessDocumentQuality} from './DocumentQualityV11036.js';
import {createCameraAnalyzer} from './cameraAnalysisClientV1104110.js';
import {canUseSinglePodFrame,needsSmallPrintReview} from './podFramePolicy.js';
import './cameraRecoveryV1104117.css';
import {preferNativeCamera,acquireCameraStream,attachCameraPreview,refreshCameraPreview,stopCameraStream,cameraMessage} from './cameraRuntimeV1104117.js';

function Icon({name}){const paths={close:'m6 6 12 12 M6 18 18 6',check:'m5 12 4 4 10-10',auto:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M9 12l2 2 4-4',flash:'m13 2-9 12h7l-1 8 10-13h-7Z',more:'M5 12h.01 M12 12h.01 M19 12h.01'};return <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;}
function fitRect(container,w,h){if(!container||!w||!h)return {x:0,y:0,width:0,height:0};const s=Math.min(container.clientWidth/w,container.clientHeight/h);return {x:(container.clientWidth-w*s)/2,y:(container.clientHeight-h*s)/2,width:w*s,height:h*s};}
const POD_SAMPLE_INTERVAL_MS=240;
function nextSampleDelay(elapsed,podMode){
  return podMode ? Math.max(180,POD_SAMPLE_INTERVAL_MS-elapsed) : Math.max(180,LIVE_ANALYSIS_INTERVAL_MS-elapsed);
}
function trackPreview(previous,detection,now,signature) {
  const current=trackBoundary(previous,detection,now);
  if (!detection.found || !current.corners) return current;
  const samePage=!previous?.signature || !signature || sameCapturePage(previous.signature,signature);
  const history=samePage && previous?.history && current.since===previous.since ? previous.history.slice(-4) : [];
  history.push(detection.corners);
  const average=detection.corners.map((_,i)=>{
    let x=0,y=0;
    for (const points of history) { x+=points[i].x; y+=points[i].y; }
    return {x:x/history.length,y:y/history.length};
  });
  // Track motion against the last observation; average only the visible outline.
  return {...current,corners:detection.corners,history,average,signature};
}
function frameCanvas(video,maxSide=4096){const s=Math.min(1,maxSide/Math.max(video.videoWidth,video.videoHeight)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(video.videoWidth*s));c.height=Math.max(1,Math.round(video.videoHeight*s));c.getContext('2d',{alpha:false}).drawImage(video,0,0,c.width,c.height);return c;}
function timeout(promise,ms){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Camera took too long')),ms);})]).finally(()=>clearTimeout(timer));}
async function nextFrame(video){await new Promise(resolve=>{let id;const finish=()=>{clearTimeout(timer);if(id!=null)video.cancelVideoFrameCallback?.(id);resolve();};const timer=setTimeout(finish,120);if(video.requestVideoFrameCallback)id=video.requestVideoFrameCallback(finish);});}

export default function CameraAdapterV3({onCapture,onCancel,findLivePageCorners,previousCameraScene,assistCapture=false,paperBurst=false,pageCount=0,showCaptureMode=false,initialCaptureMode='auto',onCaptureModeChange,cameraSession,holdDurationMs,maxPages=20,lastPage=null,profile}){
  const podMode=profile==='pod';
  const guided=typeof findLivePageCorners==='function';
  const assisted=guided && assistCapture;
  const [holdProgress,setHoldProgress]=useState(0);
  const initialHint=assisted?'Align document':guided?'Fit the whole page in view':'Point the camera at your document';
  const livePreview=useRef(null);
  const cameraEpoch=useRef(0);
  const torchInUse=useRef(false);
  const [lastAcceptedScene,setLastAcceptedScene]=useState(null);
  const cancelLatest=useRef(onCancel);
  cancelLatest.current=onCancel;
  const sampleInterval=podMode?POD_SAMPLE_INTERVAL_MS:LIVE_ANALYSIS_INTERVAL_MS;
  const videoRef=useRef(null),containerRef=useRef(null),streamRef=useRef(null),nativeInput=useRef(null),alive=useRef(true),busy=useRef(false),autoRef=useRef(!showCaptureMode || initialCaptureMode!=='manual'),captureRef=useRef(null),tracking=useRef(null),captureWindow=useRef(null),pageLock=useRef(null),observation=useRef(null),limit=useRef(false),finishRequested=useRef(false);
  const [liveMode,setLiveMode]=useState(()=>guided||!preferNativeCamera()),[retryKey,setRetryKey]=useState(0);
  const [corners,setCorners]=useState(null),[frame,setFrame]=useState({x:0,y:0,width:0,height:0}),[ready,setReady]=useState(false),[opened,setOpened]=useState(false),[capturing,setCapturing]=useState(false),[guidance,setGuidance]=useState('Opening camera…'),[error,setError]=useState(''),[auto,setAuto]=useState(!showCaptureMode || initialCaptureMode!=='manual'),[torch,setTorch]=useState(false),[hasTorch,setHasTorch]=useState(false),[thumbnail,setThumbnail]=useState(''),[options,setOptions]=useState(false),[capturePreview,setCapturePreview]=useState(''),[finishing,setFinishing]=useState(false);
  const previousPage=useRef(lastPage),previewTimer=useRef(null);
  const analyzer=useRef(null);
  limit.current=pageCount>=maxPages;
  function stop(review=false,video=videoRef.current){
    cameraEpoch.current++;
    if(video){try{video.pause()}catch{}video.srcObject=null;}
    if(!review || torchInUse.current || !cameraSession?.park(streamRef.current,stopCameraStream))stopCameraStream(streamRef.current);
    streamRef.current=null;
    torchInUse.current=false;
  }
  function resetObservations(){
    observation.current=null;tracking.current=null;captureWindow.current=null;
    setCorners(null);setReady(false);setHoldProgress(0);
  }
  function startLiveScanner(){
    autoRef.current=showCaptureMode ? auto : true;setAuto(autoRef.current);setLiveMode(true);setRetryKey(n=>n+1);setError('');
  }
  useEffect(()=>{
    if(!lastPage)return;const url=URL.createObjectURL(lastPage);setThumbnail(url);
    if(previousPage.current!==lastPage){
      clearTimeout(previewTimer.current);setCapturePreview(url);
      previewTimer.current=setTimeout(()=>setCapturePreview(''),950);
    }
    previousPage.current=lastPage;
    return()=>{clearTimeout(previewTimer.current);URL.revokeObjectURL(url);};
  },[lastPage]);
  useEffect(()=>{
    alive.current=true;
    resetObservations();
    if(!liveMode){
      setGuidance('For a reliable scan, take photos using your iPhone camera.');
      setOpened(false);
      return()=>{alive.current=false;stop();};
    }
    // Native capture has no live signature to compare with the next sheet.
    // Preserve identifiable live-page locks across retry to avoid duplicates.
    if(!pageLock.current?.signature)pageLock.current=null;
    let cancelled=false,recovering=false,wasHidden=false;
    const video=videoRef.current;
    if(!guided)analyzer.current=createCameraAnalyzer();
    setOpened(false);setGuidance('Opening live camera…');setError('');
    async function open(){
      const epoch=cameraEpoch.current;
      const expired=()=>cancelled || epoch!==cameraEpoch.current || (cameraSession && document.hidden);
      const warm=cameraSession?.take();
      try{
        const constraints=(guided||podMode) ? {audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:guided?4032:1920},height:{ideal:guided?3024:1440},aspectRatio:{ideal:4/3},frameRate:{ideal:24,max:30},...(guided?{focusMode:{ideal:'continuous'},resizeMode:{ideal:'none'}}:{})}} : undefined;
        const stream=warm || await acquireCameraStream(navigator.mediaDevices,{isCancelled:expired,constraints});
        if(expired()){stopCameraStream(stream);return;}
        streamRef.current=stream;
        if(!video){stop();return;}
        await attachCameraPreview(video,stream,{isCancelled:expired,timeoutMs:warm?900:undefined});
        if(expired())return;
        const track=stream.getVideoTracks()[0];let caps={};
        if(warm && (track?.readyState!=='live'||track.muted||stream.active===false))throw Error('Camera interrupted');
        if(guided)prepareDocumentCamera(track);
        try{caps=track?.getCapabilities?.()||{}}catch{}
        setHasTorch(caps.torch===true);
        setOpened(true);setGuidance(initialHint);
        setFrame(fitRect(containerRef.current,video.videoWidth,video.videoHeight));
      }catch(cause){
        if(expired())return;
        stop();
        // iOS can interrupt a detached stream while still reporting it live.
        // A failed reattach gets one fresh request before offering Retry.
        if(warm)return open();
        setError(guided ? (cause?.name==='NotAllowedError'?'Allow camera access, then tap Retry.':'Could not open the camera. Tap Retry.') : cameraMessage(cause));
        setGuidance('Choose phone camera or try live scanner again.');setOpened(false);
      }
    }
    function suspend(){
      if(!cameraSession || cancelled || wasHidden)return;
      wasHidden=true;
      stop();resetObservations();setOpened(false);setTorch(false);setHasTorch(false);
    }
    if(cameraSession && document.hidden)suspend();
    else void open();
    function resume(){
      if(cancelled||!alive.current)return;
      if(cameraSession){
        if(document.hidden)suspend();
        else if(wasHidden){wasHidden=false;setGuidance('Opening live camera…');setError('');void open();}
        return;
      }
      if(document.hidden){cameraEpoch.current++;wasHidden=true;resetObservations();return;}
      if(!wasHidden||recovering||!streamRef.current)return;
      wasHidden=false;recovering=true;
      const stream=streamRef.current,video=videoRef.current;
      if(!video||stream.getVideoTracks?.().some(t=>t.readyState==='ended')){
        setOpened(false);setError(guided?'Camera paused. Tap Retry.':'Camera paused. Tap Retry live scanner or use phone camera.');
        recovering=false;return;
      }
      void refreshCameraPreview(video,stream,{isCancelled:()=>cancelled})
        .then(()=>{if(!cancelled){setOpened(true);setError('');setGuidance(initialHint);}})
        .catch(cause=>{if(!cancelled){setOpened(false);setError(guided?'Camera paused. Tap Retry.':cameraMessage(cause));}})
        .finally(()=>{recovering=false;});
    }
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    if(cameraSession)window.addEventListener('pagehide',suspend);
    return()=>{
      cancelled=true;alive.current=false;
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);
      window.removeEventListener('pagehide',suspend);
      analyzer.current?.dispose();analyzer.current=null;stop(true,video);
    };
  },[liveMode,retryKey,podMode,guided,initialHint,cameraSession]);
  useEffect(()=>{
    const update=()=>setFrame(fitRect(containerRef.current,videoRef.current?.videoWidth,videoRef.current?.videoHeight));const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(update):null;if(containerRef.current)observer?.observe(containerRef.current);window.addEventListener('resize',update);return()=>{observer?.disconnect();window.removeEventListener('resize',update);};
  },[]);
  useEffect(()=>{
    if(!guided||!opened||capturing||!videoRef.current)return;
    const video=videoRef.current;
    const reposition=()=>setFrame(fitRect(containerRef.current,video.videoWidth,video.videoHeight));
    reposition();
    video.addEventListener('resize',reposition);
    const preview=watchLivePage(video,findLivePageCorners,(points,sharp,samePage,clipped,multipleSheets,progress=0,duplicatePrompt=false)=>{
      if(busy.current||finishRequested.current)return;
      if(assisted){
        setCorners(points);
        setHoldProgress(progress);
      }
      if(multipleSheets)setGuidance('Move closer to one page');
      else if(clipped)setGuidance('Move back to show all four corners');
      else if(samePage && assisted)setGuidance(!auto ? 'Ready · tap Take photo' : duplicatePrompt ? 'New page? Tap Take photo' : 'Checking page…');
      else if(samePage)setGuidance('Show the next page or tap Take photo');
      else if(showCaptureMode && !auto)setGuidance(points ? 'Ready · tap Take photo' : 'Fit the whole page, then tap Take photo');
      else if(assisted)setGuidance(!points?'Align document':progress>0?'Hold steady':'Focusing…');
      else setGuidance(points ? (sharp ? 'Hold steady' : 'Hold steady to focus') : 'Fit the whole page in view');
    }, {
      assistCapture:assisted,
      holdDurationMs:showCaptureMode ? holdDurationMs : undefined,
      previousCameraScene:lastAcceptedScene || previousCameraScene,
      isSharp:(image,corners,focus)=>guidedPageIsSharp(assessDocumentQuality,image,corners,focus),
      onAutoCapture:!showCaptureMode || auto ? ()=>captureRef.current?.({automatic:true}) ?? false : undefined,
    });
    livePreview.current=preview;
    return ()=>{
      preview.stop();livePreview.current=null;
      video.removeEventListener('resize',reposition);
    };
  },[guided,assisted,opened,capturing,findLivePageCorners,lastAcceptedScene,previousCameraScene,retryKey,showCaptureMode,auto,holdDurationMs]);
  useEffect(()=>{
    if(!liveMode||guided)return undefined;
    let cancelled=false,timer;const sample=document.createElement('canvas');
    const tick=async()=>{
      if(cancelled||finishRequested.current)return;
      // This caller returns to review after one photo; no need to analyze a next page during capture.
      if(podMode&&busy.current){timer=setTimeout(tick,sampleInterval);return;}
      const started=performance.now(),video=videoRef.current;
      if(analyzer.current?.degraded()){
        if(autoRef.current){autoRef.current=false;setAuto(false);setGuidance('Auto detection unavailable. Tap Capture or use phone camera.');}
        timer=setTimeout(tick,900);return;
      }
      if(video?.videoWidth&&video.readyState>=2&&!document.hidden&&!analyzer.current?.busy()){try{
        const s=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight));
        const w=Math.max(1,Math.round(video.videoWidth*s)),h=Math.max(1,Math.round(video.videoHeight*s));
        if(sample.width!==w)sample.width=w;if(sample.height!==h)sample.height=h;
        const ctx=sample.getContext('2d',{alpha:false,willReadFrequently:true});ctx.drawImage(video,0,0,sample.width,sample.height);const pixels=ctx.getImageData(0,0,sample.width,sample.height);
        const {detection,signature,quality}=await analyzer.current.analyze(pixels,video.videoWidth,video.videoHeight,{allowMainThread:false}),now=performance.now();
        if(cancelled||finishRequested.current)return;
        if(document.hidden){resetObservations();timer=setTimeout(tick,sampleInterval);return;}
        observation.current={detection,signature,at:now};
        pageLock.current=observePageTransition(pageLock.current,detection,signature);
        // Watch page transitions even while the captured photo is in the worker.
        // The driver often moves to the next sheet before that job completes.
        if(busy.current){timer=setTimeout(tick,nextSampleDelay(performance.now()-started,podMode));return;}
        tracking.current=trackPreview(tracking.current,detection,now,signature);setCorners(tracking.current.average??null);
        const reviewSmallPrint=podMode&&needsSmallPrintReview({quality,detection});
        const windowQuality=reviewSmallPrint?{...quality,ready:true}:quality;
        captureWindow.current=updateCaptureWindow(captureWindow.current,detection,windowQuality,now);
        setReady(captureWindow.current.ready);
        setGuidance(limit.current?'All pages captured. Tap Done.':pageLock.current?.locked?'Page captured · Done or show the next sheet':reviewSmallPrint?'Hold steady · check small print after capture':quality.issues[0]||(autoRef.current?'Hold steady…':'Ready to capture'));
        if(!finishRequested.current&&!limit.current&&!pageLock.current?.locked&&autoRef.current&&captureWindow.current.ready)captureRef.current?.({automatic:true});
      }catch{if(cancelled)return;tracking.current=null;captureWindow.current=null;setReady(false);setCorners(null);}}
      timer=setTimeout(tick,nextSampleDelay(performance.now()-started,podMode));
    };
    timer=setTimeout(tick,150);return()=>{cancelled=true;clearTimeout(timer);sample.width=sample.height=1;};
  },[liveMode,retryKey,podMode,sampleInterval,guided]);
  async function deliver(file,capture=null,acceptedScene=null){
    if(!guided)setCorners(null);
    setReady(false);setGuidance(assisted?'Captured':'Preparing page…');
    const accepted=guided ? await onCapture?.(file,capture,acceptedScene) : await onCapture?.(file,capture);
    if(accepted===false)return false;
    if(alive.current){
      tracking.current=null;captureWindow.current=null;setCorners(null);setReady(false);
      setGuidance(finishRequested.current?'Finishing captured page…':guided?'Page captured':'Page captured · Done or show the next sheet');
    }
    return true;
  }
  async function inspectFrame(canvas){
    const scale=Math.min(1,640/Math.max(canvas.width,canvas.height)),small=document.createElement('canvas');
    small.width=Math.round(canvas.width*scale);small.height=Math.round(canvas.height*scale);
    try{
      const ctx=small.getContext('2d',{willReadFrequently:true});ctx.drawImage(canvas,0,0,small.width,small.height);
      return await analyzer.current.analyze(ctx.getImageData(0,0,small.width,small.height),canvas.width,canvas.height);
    }finally{small.width=small.height=1;}
  }
  async function inspectPhoto(file){
    const url=URL.createObjectURL(file),image=new Image();
    try{
      await timeout(new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;image.src=url;}),2000);
      const canvas=document.createElement('canvas'),scale=Math.min(1,4096/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.round(image.naturalWidth*scale);canvas.height=Math.round(image.naturalHeight*scale);
      try{canvas.getContext('2d',{alpha:false}).drawImage(image,0,0,canvas.width,canvas.height);return await inspectFrame(canvas);}
      finally{canvas.width=canvas.height=1;}
    }finally{image.onload=image.onerror=null;URL.revokeObjectURL(url);}
  }
  async function capture({automatic=false}={}){
    const video=videoRef.current;if(!video?.videoWidth||busy.current||finishRequested.current||!alive.current||limit.current)return false;
    if(guided&&document.hidden)return false;
    const observed=observation.current;
    const reference=observed?.signature;
    const stablePod=podMode&&captureWindow.current?.ready&&observed&&performance.now()-observed.at<=850;
    busy.current=true;
    let best=null,bestReading=null,singlePod=false,smallPrintReview=false;
    let livePageCorners=null,liveSceneSignature=null;
    try{
      if(guided){
        // Read the visible outline before setting capturing, which stops its watcher.
        best=frameCanvas(video);
        livePageCorners=livePreview.current?.cornersFor(best) || null;
        if(automatic&&!livePageCorners)return false;
        liveSceneSignature=livePreview.current?.shutterSignature() || null;
        if(automatic&&!liveSceneSignature)return false;
      }
      pageLock.current=lockCapturedPage(observation.current?.detection,reference);
      // The green frame acknowledges the exposure we have just frozen.
      setCorners(guided&&automatic ? livePageCorners : null);
      setCapturing(true);setReady(false);setOptions(false);setError('');setGuidance('Capturing…');
      if(guided){
        const epoch=cameraEpoch.current,source=video.srcObject;
        const burst=paperBurst && assisted && automatic && podMode;
        const isCurrent=()=>alive.current && epoch===cameraEpoch.current && !finishRequested.current && !document.hidden && (!burst || source===video.srcObject);
        const nextFrameDeadline=performance.now()+(burst?210:100);
        const still=await takeDocumentStill(streamRef.current?.getVideoTracks()[0],best,livePageCorners,isCurrent,burst);
        if(!isCurrent())return false;
        if(!still && automatic){
          const select=burst?selectPaperExposure:sharperVideoExposure;
          const next=await select(video,best,livePageCorners,nextFrameDeadline,isCurrent);
          if(next)livePageCorners=next;
        }
        if(!isCurrent())return false;
        const file=still?.file || await canvasToFileV3(best,'road-ready-camera.jpg',.99);
        const reading={width:still?.width || best.width,height:still?.height || best.height,detection:{found:false,confidence:0}};
        if(!isCurrent())return false;
        const accepted=await deliver(file,bindCapture(file,reading,{method:'live-page-frame',livePageCorners:still?.corners || livePageCorners}),liveSceneSignature);
        if(accepted&&alive.current)setLastAcceptedScene(liveSceneSignature);
        return accepted;
      }
      // Retain the actual frame we measured. Re-reading the video after scoring
      // can otherwise save the next blurred frame instead of the winning one.
      for(let i=0;i<3;i++){
        if(i)await nextFrame(video);if(!alive.current)return;
        const candidate=frameCanvas(video),reading=await inspectFrame(candidate);
        if(!best || sameCapturePage(reading.signature,bestReading.signature)&&captureRank(reading.quality)>captureRank(bestReading.quality)){
          if(best)best.width=best.height=1;best=candidate;bestReading=reading;
        }else candidate.width=candidate.height=1;
        if(i===0&&stablePod&&sameCapturePage(reading.signature,reference)&&canUseSinglePodFrame(reading,observed.detection)){
          smallPrintReview=needsSmallPrintReview(reading);
          singlePod=true;
          break;
        }
      }
      let file,method=singlePod?'pod-single-frame':'video-burst',fallbackReason=singlePod?'sufficient-detail':'still-unavailable',stillMilliseconds=0;const track=streamRef.current?.getVideoTracks()[0];
      if(!singlePod&&typeof ImageCapture!=='undefined'&&track?.readyState==='live'){
        const stillStarted=performance.now();
        try{
          const camera=new ImageCapture(track);let settings={};
          try{
            const caps=await timeout(camera.getPhotoCapabilities(),400),width=caps.imageWidth?.max,height=caps.imageHeight?.max;
            if(width>0&&height>0&&width*height<=24000000)settings={imageWidth:width,imageHeight:height};
          }catch{/* Default supported still size is retained. */}
          const blob=await timeout(camera.takePhoto(settings),2000);
          fallbackReason='still-lower-quality-or-changed-page';
          if(blob.size&&blob.type.startsWith('image/')&&alive.current){
            const photo=new File([blob],'road-ready-camera.'+(blob.type==='image/png'?'png':'jpg'),{type:blob.type}),reading=await inspectPhoto(photo);
            if(sameCapturePage(reading.signature,bestReading.signature)&&captureRank(reading.quality)>=captureRank(bestReading.quality)){file=photo;bestReading=reading;method='native-still';fallbackReason='';}
          }
        }catch{fallbackReason='still-failed-or-timed-out';}
        finally{stillMilliseconds=Math.round(performance.now()-stillStarted);}
      }
      if(!alive.current)return;
      if(automatic&&!smallPrintReview&&!canAutoDeliver(bestReading,reference)){
        pageLock.current=null;tracking.current=null;captureWindow.current=null;
        setGuidance(bestReading.quality.issues[0]||'Hold the page steady for a sharper photo');return;
      }
      if(!file)file=await canvasToFileV3(best,'road-ready-camera.jpg',.99);
      if(alive.current)await deliver(file,bindCapture(file,bestReading,{method,fallbackReason,stillMilliseconds,...(smallPrintReview?{smallPrintReview:true}:{})}));
    }catch(cause){pageLock.current=null;if(alive.current)setError(cause.message||'Could not add this page. Try again.');return false;}
    finally{if(best)best.width=best.height=1;busy.current=false;if(alive.current){if(guided)setCorners(null);setCapturing(false);if(finishRequested.current)finishClose();}}
  }
  captureRef.current=capture;
  async function nativeChanged(event){const file=event.target.files?.[0];event.target.value='';if(!file||busy.current||finishRequested.current||limit.current)return;busy.current=true;pageLock.current=lockCapturedPage(observation.current?.detection,observation.current?.signature);setCapturing(true);setCorners(null);setOptions(false);setError('');try{await deliver(file);}catch(cause){pageLock.current=null;if(alive.current)setError(cause.message||'Could not add this page.');}finally{busy.current=false;if(alive.current){setCapturing(false);if(finishRequested.current)finishClose();}}}
  async function toggleTorch(){
    const epoch=cameraEpoch.current;
    torchInUse.current=true;
    try{
      await streamRef.current?.getVideoTracks()[0]?.applyConstraints({advanced:[{torch:!torch}]});
      if(epoch===cameraEpoch.current){torchInUse.current=!torch;setTorch(!torch);}
    }catch{if(epoch===cameraEpoch.current)setHasTorch(false);}
  }
  function finishClose(){alive.current=false;stop();cancelLatest.current?.();}
  function close(){
    finishRequested.current=true;autoRef.current=false;setFinishing(true);setOptions(false);setGuidance('Finishing captured page…');
    if(!busy.current)finishClose();
  }
  const points=corners?.map(p=>`${frame.x+p.x*frame.width},${frame.y+p.y*frame.height}`).join(' ');
  const hint=assisted && opened && !error ? (capturing?'capture':showCaptureMode&&!auto?'manual':guidance==='Hold steady'?'hold':guidance==='Focusing…'?'focus':'align') : undefined;
  return <section data-smart-camera="110329" className="scan-camera-v333" aria-label="Document camera">
    <header>
      {guided&&pageCount>0
        ? <button type="button" data-review-pages disabled={finishing||capturing} onClick={close}>Review ({pageCount})</button>
        : <button type="button" disabled={finishing||(guided&&capturing)} onClick={close} aria-label="Close camera"><Icon name="close"/></button>}
      <b>Scan document</b>
      {(pageCount>0||capturing)&&!podMode&&!guided?<button type="button" className="scan-camera-done-v333" disabled={finishing} onClick={close} aria-label={pageCount?`Review (${pageCount})`:'Finish capture'}><Icon name="check"/><span>{finishing?'Finishing…':'Done'}</span></button>:<span className="scan-camera-header-space-v333"/>}
    </header>
    <div ref={containerRef} className="scan-camera-view-v333">
      <video ref={videoRef} autoPlay playsInline muted/>
      {assisted&&points&&frame.width>0&&opened&&!capturing&&!capturePreview&&
        <svg data-alignment-outline={hint} viewBox={`0 0 ${frame.width+frame.x*2} ${frame.height+frame.y*2}`} preserveAspectRatio="none" aria-hidden="true">
          <polygon points={points} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
        </svg>}
      {points&&frame.width>0&&opened&&(guided?capturing:!capturing)&&!capturePreview&&<svg viewBox={`0 0 ${frame.width+frame.x*2} ${frame.height+frame.y*2}`} preserveAspectRatio="none" className="scan-camera-outline-v333" data-live-page-outline={guided?'true':undefined} aria-hidden="true">{guided ? <>
        <polygon points={points} fill="rgba(22,190,102,.06)" stroke="#44ef86" strokeWidth="3" vectorEffect="non-scaling-stroke"/>
        {corners.map((point,i)=><circle key={i} cx={frame.x+point.x*frame.width} cy={frame.y+point.y*frame.height} r="4" fill="#44ef86" stroke="#133523" strokeWidth="1"/>)}
      </> : <polygon points={points} fill={ready?'rgba(38,190,125,.18)':'rgba(56,163,255,.08)'} stroke={ready?'#26be7d':'#38a3ff'} strokeWidth="2" vectorEffect="non-scaling-stroke"/>}</svg>}
      {capturePreview&&<div className="scan-capture-preview-v334" aria-label="Captured page preview" key={capturePreview}><img src={capturePreview} alt="Captured document"/><span><Icon name="check"/>Page added</span></div>}
      <div className="scan-camera-guidance-v333" data-capture-hint={hint} role="status">{error||guidance}
        {hint==='hold'&&<span aria-hidden="true" style={{transform:`scaleX(${holdProgress})`}}/>}
      </div>
      {guided && error && <div className="scan-camera-recovery-v1104117"><button type="button" className="scan-camera-retry-v1104117" onClick={startLiveScanner}>Retry</button></div>}
      {!guided&&(!opened||!liveMode||error)&&<div className="scan-camera-recovery-v1104117">
         <button type="button" className="scan-camera-fallback-v333" disabled={capturing} onClick={()=>{setLiveMode(false);nativeInput.current?.click();}}>{podMode?'Take phone photo':'Take photo with phone camera'}</button>
         {(!liveMode||error)&&<button type="button" className="scan-camera-retry-v1104117" disabled={capturing} onClick={startLiveScanner}>Try live scanner</button>}
       </div>}
    </div>
    <footer>
      <div className="scan-camera-controls-v333">
        {(!guided||showCaptureMode)&&<button type="button" disabled={capturing} aria-pressed={auto} aria-label={showCaptureMode ? 'Capture mode: '+(auto?'Automatic. Switch to Manual':'Manual. Switch to Automatic') : undefined} onClick={()=>{const next=!auto;autoRef.current=next;setAuto(next);captureWindow.current=null;setHoldProgress(0);onCaptureModeChange?.(next?'auto':'manual');setGuidance(next?'Align document':'Ready · tap Take photo');}}><Icon name="auto"/><span>{auto?'Auto':'Manual'}</span></button>}
        {hasTorch&&<button type="button" disabled={capturing} aria-label={torch?'Flash on':'Flash off'} aria-pressed={torch} onClick={toggleTorch}><Icon name="flash"/><span>Flash</span></button>}
        {!guided&&<button type="button" disabled={capturing} aria-label="Camera options" aria-expanded={options} onClick={()=>setOptions(!options)}><Icon name="more"/><span>More</span></button>}
      </div>
      {!guided&&options&&<div className="scan-camera-options-v333"><button type="button" disabled={capturing||pageCount>=maxPages} onClick={()=>{autoRef.current=false;setAuto(false);setLiveMode(false);nativeInput.current?.click();}}>Use phone camera</button></div>}
      <div className="scan-camera-shutter-row-v333">
        {thumbnail?<button type="button" className="scan-camera-thumbnail-v333" disabled={finishing} onClick={close} aria-label={`Open ${pageCount} captured pages`}><img src={thumbnail} alt="Last captured page"/><span>{pageCount}</span></button>:<span/>}
        <button type="button" className="scan-camera-shutter-v333" disabled={!opened||capturing||pageCount>=maxPages} onClick={capture} aria-label={podMode?'Take photo':'Capture document'}>{capturing&&<span className="scan-camera-spinner-v333"/>}{podMode&&<span className="pod-camera-shutter-label">Take photo</span>}</button>
        <span aria-label={`${pageCount} pages captured`} className="scan-camera-count-v333">{pageCount?`${pageCount}/${maxPages}`:''}</span>
      </div>
      <input ref={nativeInput} type="file" accept="image/*" capture="environment" hidden onChange={nativeChanged}/>
    </footer>
  </section>;
}
