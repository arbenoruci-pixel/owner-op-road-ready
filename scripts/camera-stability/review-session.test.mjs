import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import TestRenderer,{act} from 'react-test-renderer';
import {transformSync} from 'next/dist/build/swc/index.js';
import * as cameraRuntime from '../scanner-paper/cameraRuntime.js';
import * as session from '../../app/operator/scanCameraSession.js';
import * as scannerReview from '../../app/operator/scannerReview.js';

// Exercise the actual scanner dialog and adapter lifecycle. Replace the device,
// image-processing and IO boundaries with local test doubles.
function component(filename, dependencies) {
  const {code}=transformSync(readFileSync(filename,'utf8'),{
    filename,jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'automatic'}},target:'es2022'},
    module:{type:'commonjs'},
  });
  const exports={};
  const require=path=>path==='react'?React:path==='react/jsx-runtime'?jsxRuntime:dependencies[path] || {};
  new Function('require','exports',code)(require,exports);
  return exports.default;
}

async function fixture(t,props={purpose:'bol',training:true}) {
  const tracks=[],videos=[];
  const corners=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
  let watchers=0,failPlay=false,root,outline,preview,signatureReads=0,failDecode=false,draft;
  const doc=Object.assign(new EventTarget(),{hidden:false,createElement:()=>({getContext:()=>({drawImage(){}})})});
  const win=new EventTarget();
  const navigator={mediaDevices:{async getUserMedia(){
    const track=Object.assign(new EventTarget(),{readyState:'live',stop(){this.readyState='ended';},getCapabilities:()=>({torch:true}),applyConstraints:async()=>{}});
    tracks.push(track);
    return {getTracks:()=>[track],getVideoTracks:()=>[track]};
  }}};
  for (const [name,value] of Object.entries({document:doc,window:win,navigator})) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name];});
  }
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const Camera=component('scripts/scanner-paper/CameraAdapter.jsx',{
    './cameraRuntimeV1104117.js':cameraRuntime,
    './documentStill.js':{prepareDocumentCamera(){},takeDocumentStill:async()=>null,selectPaperExposure:async()=>null},
    './pageTransitionV110333.js':{lockCapturedPage:()=>null},
    './imageUtilsV3.js':{canvasToFileV3:async()=>new File(['page'],'bol.jpg',{type:'image/jpeg'})},
    './captureGeometryV1104110.js':{bindCapture:(_file,_read,meta)=>meta},
    './livePagePreview.js':{watchLivePage(_video,_find,report,options){
      watchers++;outline=report;preview=options;
      return {stop(){watchers--;},cornersFor:()=>corners,get shutterSignature(){signatureReads++;return undefined;}};
    }},
  });
  const Scanner=component('app/operator/PodScanner.jsx',{
    '../../source/src/modules/scan/v3/CameraAdapterV3.jsx':Camera,
    './scanCameraSession.js':session,
    './scannerLaunchVisibility.js':{scannerLaunchVisible:()=>true},
    './scannerAdaptation.js':{createPageFeedback:()=>({track(){},review(){}})},
    './liveDocCorners.js':{findLivePageCorners(){},releaseLivePageCorners(){},captureModelBucket:()=>null},
    './scannerReview.js':{...scannerReview,readScannerCaptureMode:()=>'auto',rememberScannerCaptureMode:mode=>mode},
    './pendingStopDocuments.js':{stopDocumentStore:{readDraft:async()=>null,saveDraft:async(_scope,value)=>{draft=value;},removeDraft:async()=>{}}},
    './podUpload.js':{prepareReviewedPod:async()=>{},uploadReviewedPod:async()=>{}},
    './podPageClient.js':{processPodPage:async file=>{
      if(failDecode){failDecode=false;throw Error('temporary decode failure');}
      return {result:{displayFile:file,metadata:{captureManifest:{perspective:{},boundary:{}}}}};
    }},
    '../../scripts/v110328/scanIntake.js':{MAX_PHOTO_PAGES:10,MAX_POD_PHOTO_PAGES:10,normalizeScanFile:async f=>f,validateSelection(){}},
  });
  function createNodeMock(e) {
    if(e.type==='video'){
      const video=Object.assign(new EventTarget(),{videoWidth:1100,videoHeight:1500,readyState:4,pause(){},async play(){
        if(failPlay){failPlay=false;throw Error('preview interrupted');}
      }});
      videos.push(video);return video;
    }
    if(e.type==='dialog')return {showModal(){},close(){}};
    if(e.type==='input')return {click(){}};
    return {clientWidth:390,clientHeight:770};
  }
  await act(async()=>{root=TestRenderer.create(React.createElement(Scanner,{...props,onCancel(){}}),{createNodeMock});});
  t.after(async()=>{await act(async()=>root.unmount());});
  const button=label=>root.root.findAllByType('button').find(b=>b.props['aria-label']===label||b.children.includes(label));
  async function press(label){
    const b=button(label);
    assert.ok(b && !b.props.disabled,label+' enabled');
    await act(async()=>{await b.props.onClick();});
  }
  return {tracks,videos,press,doc,win,root,watchers:()=>watchers,failPlay:()=>{failPlay=true;},
    failDecode:()=>{failDecode=true;},draft:()=>draft,
    preview:()=>preview,signatureReads:()=>signatureReads,
    hold:()=>act(async()=>outline(corners,true,false,false,false,.5))};
}

test('a failed retake replaces the same page on retry and keeps pending overflow',async t=>{
  const f=await fixture(t,{purpose:'bol',continuousBol:true,draftScope:{userId:'test'}});
  const photos=Array.from({length:11},(_,n)=>new File([String(n)],n+'.jpg',{type:'image/jpeg'}));
  await f.press('Import');
  await act(async()=>f.root.root.findByType('input').props.onChange({target:{files:photos}}));
  assert.equal(f.draft().pages.length,10);
  assert.equal(f.draft().waiting[0],photos[10]);
  await f.press('Retake');
  f.failDecode();
  await f.press('Take photo');
  const failed=f.draft();
  assert.equal(failed.replaceIndex,0);
  assert.equal(failed.pages[0].original,photos[0]);
  assert.equal(failed.waiting.length,2);
  await f.press('Retry retake');
  const saved=f.draft();
  assert.equal(saved.replaceIndex,null);
  assert.equal(saved.pages.length,10);
  assert.equal(saved.pages[0].original,failed.waiting[0]);
  assert.equal(saved.pages[9].original,photos[9]);
  assert.equal(saved.waiting.length,1);
  assert.equal(saved.waiting[0],photos[10]);
});

for(const props of [{purpose:'bol',training:true},{purpose:'pod',draftScope:{userId:'test'}}]){
  test(props.purpose+' Add more reuses one stream, with no preview or analysis during review',async t=>{
    const f=await fixture(t,props);
    await f.press('Take photo');
    assert.equal(f.watchers(),0);
    assert.equal(f.videos[0].srcObject,null);
    assert.equal(f.tracks[0].readyState,'live');
    await f.press('Add more');
    assert.equal(f.watchers(),1);
    assert.equal(f.tracks.length,1);
    assert.equal(f.tracks[0].readyState,'live');
    assert.ok(f.preview().previousCameraScene==null);
    assert.equal(f.preview().nextPage,true);
    await f.hold();
    assert.equal(f.root.root.findByProps({role:'status'}).children[0],'Hold steady');
    await f.press('Capture mode: Automatic. Switch to Manual');
    await f.hold();
    assert.equal(f.root.root.findByProps({role:'status'}).children[0],'Ready · tap Take photo');
    assert.equal(f.preview().onAutoCapture,undefined);
    await f.press('Capture mode: Manual. Switch to Automatic');
    assert.equal(f.watchers(),1);
    assert.equal(f.tracks.length,1);
    await act(async()=>{assert.equal(await f.preview().onAutoCapture(),true);});
    assert.equal(f.signatureReads(),0,'no page fingerprint is needed for either manual or automatic capture');
    assert.equal(f.watchers(),0);
    await act(async()=>{t.mock.timers.tick(12000);});
    assert.equal(f.tracks[0].readyState,'ended');
    await f.press('Add more');
    assert.equal(f.tracks.length,2);
    await act(async()=>f.root.unmount());
    assert.equal(f.tracks[1].readyState,'ended');
  });
}

test('a stale track and failed reattach reacquire once; review releases on file selection',async t=>{
  const f=await fixture(t);
  await f.press('Take photo');f.tracks[0].stop();
  await f.press('Add more');
  assert.equal(f.tracks.length,2);
  await f.press('Take photo');f.failPlay();
  await f.press('Add more');
  assert.equal(f.tracks.length,3);
  assert.equal(f.tracks[1].readyState,'ended');
  await f.press('Take photo');
  await f.press('Add photos');
  assert.equal(f.tracks[2].readyState,'ended');
});

test('background stops preview and review; a lit torch cannot stay on',async t=>{
  const f=await fixture(t);
  const hide=async hidden=>act(async()=>{f.doc.hidden=hidden;f.doc.dispatchEvent(new Event('visibilitychange'));});
  await hide(true);
  assert.equal(f.tracks[0].readyState,'ended');
  await hide(false);
  await f.press('Take photo');
  await hide(true);await hide(false);
  assert.equal(f.tracks[1].readyState,'ended');
  assert.equal(f.tracks.length,2);
  await f.press('Add more');
  await f.press('Flash off');await f.press('Take photo');
  assert.equal(f.tracks[2].readyState,'ended');
  await f.press('Add more');await f.press('Take photo');
  f.tracks[3].dispatchEvent(new Event('mute'));
  assert.equal(f.tracks[3].readyState,'ended');
  await f.press('Add more');await f.press('Take photo');
  f.win.dispatchEvent(new Event('pagehide'));
  assert.equal(f.tracks[4].readyState,'ended');
});

test('leaving review, changing mode and closing the scanner release the parked device',async t=>{
  const f=await fixture(t);
  await f.press('Take photo');await f.press('Zoom page');
  assert.equal(f.tracks[0].readyState,'ended');
  await f.press('Back');await f.press('Add more');await f.press('Take photo');
  await f.press('Close');
  assert.equal(f.tracks[1].readyState,'ended');
  await f.press('Keep editing');await f.press('Add more');await f.press('Take photo');
  await f.press('Retake');
  assert.equal(f.tracks[2].readyState,'ended');
  await f.press('Take photo');
  assert.equal(f.tracks[3].readyState,'live');
  await act(async()=>f.root.unmount());
  assert.equal(f.tracks[3].readyState,'ended');
});

test('saving a reviewed BOL releases the device immediately',async t=>{
  const f=await fixture(t);
  await f.press('Take photo');
  await f.press('Save BOL');
  assert.equal(f.tracks[0].readyState,'ended');
});
