import assert from 'node:assert/strict';
import test from 'node:test';
import {guidedPageIsSharp,watchLivePage} from './livePagePreview.js';

const corners=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
const metrics={mean:146,sharpness:305,textTileCount:10,textSharpness:195,edgeRatio:.04};

// Same field of view and forms as the fast-shutter fixture. Only the printed
// bars change between pages. Keep camera exposures separate from clock ticks.
async function camera(t) {
  let now=0, preview, present;
  const frame={method:'paper-contour',corners,form:1,metrics};
  const video=Object.assign(new EventTarget(),{
    videoWidth:180,videoHeight:240,paused:false,currentTime:0,readyState:4,
    requestVideoFrameCallback(fn){present=fn;return 1;},
    cancelVideoFrameCallback(){present=null;},
  });
  const doc=Object.assign(new EventTarget(),{hidden:false,createElement:()=>({
    getContext:()=>({drawImage(){},getImageData(x,y,width,height){
      const data=new Uint8ClampedArray(4*width*height).fill(190);
      if(width>24) for(let j=40;j<190;j++)for(let i=30;i<150;i++){
        const offset=(j*width+i+(frame.shift || 0))*4;
        if(j%18<2 || j<98 && (frame.form===1?i:j)%10<4) data.fill(30,offset,offset+3);
      }
      return {data,width,height};
    }}),
  })});
  t.after(()=>{preview?.stop();t.mock.timers.reset();});
  for(const [key,value] of [['document',doc],['performance',{now:()=>now}]]){
    const prior=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key];});
  }
  t.mock.timers.enable({apis:['setTimeout']});
  async function tick(count,fresh=true){
    for(let i=0;i<count;i++){
      now+=65;
      video.currentTime+=.065;
      if(fresh)present();
      t.mock.timers.tick(65);
      await Promise.resolve();
      await Promise.resolve();
    }
  }
  async function open(previousCameraScene,manual=false){
    preview?.stop();
    const start=now,shots=[],updates=[];
    preview=watchLivePage(video,async()=>frame,(...args)=>updates.push({at:now-start,args}),{
      assistCapture:true,holdDurationMs:450,nextPage:Boolean(previousCameraScene),previousCameraScene,
      isSharp:(image,quad,focus)=>guidedPageIsSharp(()=>({metrics:frame.metrics}),image,quad,focus),
      onAutoCapture:manual?undefined:()=>shots.push(now-start),
    });
    await Promise.resolve();
    return {shots,updates,manualReady:()=>Boolean(preview.shutterSignature()?.print &&
      preview.cornersFor({width:180,height:240})?.length===4)};
  }
  const first=await open();
  await tick(10);
  assert.equal(first.shots.length,1);
  const previous=preview.shutterSignature();
  assert.ok(previous.print);
  return {frame,tick,addMore:manual=>open(previous,manual)};
}

test('each Add more tap accepts the identical page once without a prompt',async t=>{
  const {tick,addMore}=await camera(t);
  for(let n=0;n<3;n++){
    const page=await addMore();
    assert.ok(page.manualReady());
    await tick(34);
    assert.deepEqual(page.shots,[325]);
    assert.ok(page.updates.every(({args})=>!args[2]),'no duplicate prompt');
  }
});

test('Add more retains the quick shutter on a distinct page and respects Manual',async t=>{
  const {frame,tick,addMore}=await camera(t);
  frame.form=2;
  const page=await addMore();
  await tick(12);
  assert.deepEqual(page.shots,[325]);
  assert.ok(!page.updates.some(({args})=>args[2]));
  for(const form of [1,2]){
    frame.form=form;
    const manual=await addMore(true);
    await tick(34);
    assert.deepEqual(manual.shots,[]);
    assert.ok(manual.manualReady());
  }
});

test('Add more cannot auto-capture stale, blurred, moving or cropped frames',async t=>{
  const {frame,tick,addMore}=await camera(t);
  frame.form=2;
  const frozen=await addMore();
  await tick(40,false);
  assert.deepEqual(frozen.shots,[],'a ticking video clock is not a fresh exposure');
  frame.metrics={...metrics,textSharpness:20};
  const blurred=await addMore();
  await tick(40);
  assert.deepEqual(blurred.shots,[]);
  frame.metrics=metrics;
  frame.clipped=true;
  const cropped=await addMore();
  await tick(40);
  assert.deepEqual(cropped.shots,[]);
  frame.clipped=false;
  const moving=await addMore();
  for(let i=0;i<20;i++){
    frame.shift=i%2 ? 9 : -9;
    frame.corners=corners.map(p=>({...p,x:p.x+frame.shift/179}));
    await tick(2);
  }
  assert.deepEqual(moving.shots,[]);
});

test('an identical form still needs fresh sharp exposures on Add more',async t=>{
  const {frame,tick,addMore}=await camera(t);
  const page=await addMore();
  frame.metrics={...metrics,textSharpness:16};
  await tick(20);
  assert.deepEqual(page.shots,[]);
  frame.metrics=metrics;
  await tick(12);
  assert.equal(page.shots.length,1);
});
