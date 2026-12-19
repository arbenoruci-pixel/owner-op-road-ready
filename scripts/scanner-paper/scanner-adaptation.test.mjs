import test from 'node:test';
import assert from 'node:assert/strict';
import {cameraConditions,createPageFeedback,createEdgeSchedule,modelDelay} from '../../app/operator/scannerAdaptation.js';

function scene(background,light=190){
  const width=96,height=128,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const rim=x<8 || x>=width-8 || y<10 || y>=height-10;
    const value=rim?(background==='rug'?25+60*((x+y)%2):background):light-(y%16===12?45:0);
    data.set([value,value,value,255],4*(y*width+x));
  }
  return {width,height,data};
}
function store(value=null){
  return {writes:0,getItem(){return value;},setItem(key,next){this.writes++;value=next;}};
}

test('texture, light and contrast are distinct, blank or obscured frames abstain',()=>{
  assert.deepEqual(['rug',180,25].map(b=>cameraConditions(scene(b))),[0,1,2]);
  assert.deepEqual(['rug',110,25].map(b=>cameraConditions(scene(b,110))),[3,4,5]);
  const frame=scene(25);frame.data.fill(190);
  assert.equal(cameraConditions(frame),null);
  // A single thin line between rows of the coarse exposure grid.
  frame.data.fill(38,4*(38*96+24),4*(38*96+72));
  assert.equal(cameraConditions(frame),1);
  assert.equal(cameraConditions(scene('rug',39)),null);
});

test('repeated misses can start assistance earlier on a patterned background, old misses expire',()=>{
  const scheduler=createEdgeSchedule(store()),frame=scene('rug');
  assert.equal(scheduler.needed(frame,0),null);
  assert.equal(scheduler.needed(frame,2000),null);
  assert.equal(scheduler.needed(frame,2180),null);
  assert.equal(scheduler.needed(frame,2350),0);
  assert.equal(scheduler.needed(frame,2360),0);
  scheduler.reset();
  assert.equal(scheduler.needed(frame,2365),null);
  const blank=scene(120);blank.data.fill(170);
  assert.equal(scheduler.needed(blank,2800),null);
});

test('save and correction adjust timing for the same conditions only, without storing page data',()=>{
  const storage=store(),feedback=createPageFeedback(storage);
  const page={preview:'private-file',corners:[{x:.1234,y:.6789}]};
  const old=modelDelay(0,storage);
  feedback.track(page,0);
  assert.equal(storage.writes,0);
  feedback.review(page,true);
  feedback.review(page,true);
  assert.equal(storage.writes,1);
  assert.deepEqual(JSON.parse(storage.getItem()),[35,0,0,0,0,0]);
  assert.ok(modelDelay(0,storage)<old);
  const next=createEdgeSchedule(storage);
  assert.equal(next.needed(scene('rug'),0),null);
  assert.equal(next.needed(scene('rug'),260),0);
  const replacement={};
  feedback.track(replacement,0);feedback.review(replacement,false);
  assert.ok(modelDelay(0,storage)>old);
  assert.equal(modelDelay(3,storage),300);
  for(const field of ['needsReview','softPrint','partialPage','smallPrintReview','issue']){
    const suspect={[field]:true};
    feedback.track(suspect,0);feedback.review(suspect,true);
  }
  feedback.review({},true);
  assert.equal(storage.writes,2);
});

test('unavailable or corrupted preferences never block a scan or override timing limits',()=>{
  for(const storage of [store('{oops'),store('[100000,1,2,3,4,5]'),store('[null,0,0,0,0,0]'),
    {getItem(){throw Error('unavailable');},setItem(){throw Error('unavailable');}}]){
    assert.equal(modelDelay(0,storage),320);
    const feedback=createPageFeedback(storage);
    for(let i=0;i<30;i++){
      const pending={};
      feedback.track(pending,0);feedback.review(pending,i<15);
      assert.ok(modelDelay(0,storage)>=80 && modelDelay(0,storage)<=560);
    }
  }
});
