import assert from 'node:assert/strict';
import test from 'node:test';
import {guidedPageIsSharp,watchLivePage} from './livePagePreview.js';

const corners=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
const clear={mean:146,sharpness:305,textTileCount:10,textSharpness:195,edgeRatio:.04};
const normal={...clear,textSharpness:106};

// The coarse scene is identical on two forms. Only their printed bars differ.
function fixture(t) {
  let now=0, preview;
  const video=Object.assign(new EventTarget(),{videoWidth:180,videoHeight:240,paused:false,currentTime:0,readyState:4});
  const frame={method:'paper-contour',corners,metrics:clear,form:1};
  const doc=Object.assign(new EventTarget(),{hidden:false,createElement:()=>({
    getContext:()=>({drawImage(){},getImageData(x,y,width,height){
      const data=new Uint8ClampedArray(4*width*height).fill(190);
      if (width>24) for(let j=40;j<190;j++)for(let i=30;i<150;i++){
        if(j%18<2 || j<98 && (frame.form===1?i:j)%10<4) data.fill(30,(j*width+i)*4,(j*width+i)*4+3);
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
  const settle=async()=>{await Promise.resolve();await Promise.resolve();};
  async function start(previousCameraScene,manual=false){
    preview?.stop();
    const startAt=now,shots=[];
    let measured;
    preview=watchLivePage(video,async image=>{
      measured=image;
      return frame.miss ? null : frame;
    },()=>{},{
      assistCapture:true,holdDurationMs:450,previousCameraScene,
      isSharp:(image,quad,focus)=>guidedPageIsSharp(()=>({
        metrics:image===measured ? frame.metrics : frame.finalMetrics || frame.metrics,
      }),image,quad,focus),
      onAutoCapture:manual?undefined:()=>shots.push(now-startAt),
    });
    await settle();
    return {shots,signature:()=>preview.shutterSignature()};
  }
  async function tick(n,ms=65,fresh=true){
    for(let i=0;i<n;i++){
      now+=ms;
      if(fresh) video.currentTime+=ms/1000;
      t.mock.timers.tick(ms);
      await settle();
    }
  }
  return {frame,start,tick};
}

test('clear paperwork captures earlier while the previous print stays locked',async t=>{
  const {frame,start,tick}=fixture(t);
  const first=await start();
  await tick(12);
  assert.deepEqual(first.shots,[455]);
  const prior=first.signature();
  const locked=await start(prior);
  await tick(20);
  assert.deepEqual(locked.shots,[]);
  assert.ok(locked.signature().print,'manual re-capture stays available');
  frame.form=2;
  const next=await start(prior);
  await tick(10);
  assert.deepEqual(next.shots,[325]);
  const manual=await start(prior,true);
  await tick(14);
  assert.deepEqual(manual.shots,[]);
});

test('model-only corners, low print detail or detection gaps keep the full hold',async t=>{
  const {frame,start,tick}=fixture(t);
  for(const config of [{method:'model'},{metrics:normal},{corners:corners.map(p=>({...p,x:p.x-.07}))}]){
    Object.assign(frame,{method:'paper-contour',corners,metrics:clear},config);
    const page=await start();
    await tick(11);
    assert.deepEqual(page.shots,[715]);
  }
  frame.corners=corners;
  const page=await start();
  await tick(2);
  frame.miss=true;await tick(1);
  frame.miss=false;await tick(6);
  assert.deepEqual(page.shots,[]);
});

test('the shorter hold still needs fresh frames and focus at the shutter',async t=>{
  const {frame,start,tick}=fixture(t);
  const frozen=await start();
  await tick(12,65,false);
  assert.deepEqual(frozen.shots,[]);
  const few=await start();
  await tick(3,140);
  await tick(1,65,false);
  assert.deepEqual(few.shots,[]);
  frame.finalMetrics=normal;
  const soft=await start();
  await tick(9);
  assert.deepEqual(soft.shots,[]);
  frame.finalMetrics=clear;
  await tick(5);
  assert.deepEqual(soft.shots,[910]);
});
