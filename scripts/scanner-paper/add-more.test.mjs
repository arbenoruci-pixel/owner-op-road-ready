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
      assistCapture:true,holdDurationMs:450,previousCameraScene,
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

test('Add more offers confirmation for a duplicate and captures a different sheet only once',async t=>{
  const {frame,tick,addMore}=await camera(t);
  const page=await addMore();
  assert.ok(page.manualReady(),'manual shutter is available before the confirmation hint');
  await tick(19); // 1,235 ms
  const hint=page.updates.find(({args})=>args[6]===true);
  assert.ok(hint && hint.at>=650 && hint.at<=1250,'wait briefly for a new sheet before offering confirmation');
  assert.deepEqual(hint.args.slice(1),[undefined,true,false,false,0,true]);
  await tick(20);
  assert.deepEqual(page.shots,[],'waiting on an unchanged page must never duplicate it');
  assert.ok(page.manualReady(),'a driver may intentionally capture the same form');
  frame.form=2;
  await tick(7);
  assert.equal(page.shots.length,1,'a fresh page resumes Auto within one poll plus the short hold');
  assert.ok(!page.updates.at(-1).args[6],'the old confirmation clears on the new page');
  await tick(35);
  assert.equal(page.shots.length,1,'holding the new page does not produce a second shutter');
});

test('Add more retains the quick shutter on a distinct page and respects Manual',async t=>{
  const {frame,tick,addMore}=await camera(t);
  frame.form=2;
  const page=await addMore();
  await tick(12);
  assert.deepEqual(page.shots,[325]);
  assert.ok(!page.updates.some(({args})=>args[6]));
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

test('a duplicate needs a fresh stable hold after interrupted focus, framing or exposure',async t=>{
  const {frame,tick,addMore}=await camera(t);
  for(const cause of ['blur','clip','motion','freeze','multiple']){
    const page=await addMore();
    await tick(8); // Start an otherwise qualifying hold.
    for(let i=0;i<11;i++){
      frame.metrics=cause==='blur' ? {...metrics,textSharpness:16} : metrics;
      frame.clipped=cause==='clip';
      frame.multipleSheets=cause==='multiple';
      frame.shift=cause==='motion' ? (i%2 ? 9 : -9) : 0;
      frame.corners=corners.map(p=>({...p,x:p.x+frame.shift/179}));
      await tick(2,cause!=='freeze');
    }
    Object.assign(frame,{corners,metrics,shift:0,clipped:false,multipleSheets:false});
    await tick(4);
    assert.ok(!page.updates.some(({args})=>args[6]),cause+' resets the pending suggestion');
    await tick(19);
    assert.ok(page.updates.some(({args})=>args[6]),cause+' recovers after stable focus');
    assert.deepEqual(page.shots,[],cause+' never adds another copy');
  }
});
