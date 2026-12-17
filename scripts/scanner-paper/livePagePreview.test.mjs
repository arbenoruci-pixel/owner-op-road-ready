import assert from 'node:assert/strict';
import test from 'node:test';
import {watchLivePage} from './livePagePreview.js';

test('live corners follow the current sheet, clear on motion and bind only to matching shutter pixels', async t => {
  let now = 0;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousClock = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const doc = Object.assign(new EventTarget(), {hidden:false,createElement:() => {
    let tone, form;
    const context = {
      drawImage(source) { tone = source.tone; form = source.form; },
      getImageData(x, y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4).fill(tone);
        // Both forms have identical coarse backgrounds. Only printed bars differ.
        if (form && width > 24) {
          for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
              const narrow = form >= 3;
              const barcode = col > width*.25 && col < width*.75 && row > height*.26 && row < height*(narrow ? .32 : .48);
              const bars = narrow ? (col+(form-3)*2)%10 < 4 : form === 1 ? col%12 < 5 : row%16 < 7;
              const ink = barcode && bars;
              const line = row%22 < 2 && col > width*.20 && col < width*.80;
              if (ink || line) data.fill(30,4*(row*width+col),4*(row*width+col)+3);
            }
          }
        }
        return {width, height, data};
      },
    };
    return {getContext:() => context};
  }});
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true});
  Object.defineProperty(globalThis,'performance',{value:{now:()=>now},configurable:true});
  t.mock.timers.enable({apis:['setTimeout']});
  const video = Object.assign(new EventTarget(), {videoWidth:360,videoHeight:480,readyState:3,paused:false,tone:190});
  const capture = () => ({width:video.videoWidth,height:video.videoHeight,tone:video.tone});
  const points = [{x:.08,y:.1},{x:.91,y:.09},{x:.94,y:.89},{x:.1,y:.92}];
  const events = [], pending = [];
  const advance = () => {now += 130; t.mock.timers.tick(130);};
  const resolve = async result => {pending.shift()(result); await Promise.resolve();};
  const preview = watchLivePage(video, () => new Promise(done => pending.push(done)), corners => events.push(corners));
  try {
    await resolve({corners:points});
    assert.deepEqual(events.at(-1),points);
    assert.deepEqual(preview.cornersFor(capture()),points);
    assert.deepEqual(preview.cornersFor({...capture(),tone:150}),points,'JPEG handoff uses the same live sampler on dense print');
    assert.equal(preview.cornersFor({...capture(),width:480,height:360}),null);
    advance(); await resolve(null);
    assert.deepEqual(events.at(-1),points,'a brief miss with the same page in view keeps the outline');
    for (let i=0;i<3;i++) { advance(); await resolve(null); }
    assert.equal(events.at(-1),null,'misses do not renew the last measured outline');
    advance(); await resolve({corners:points});
    advance();
    video.tone = 48;
    assert.equal(preview.cornersFor(capture()),null,'shutter notices movement before the next sample');
    advance();
    assert.equal(events.at(-1),null);
    await resolve({corners:points});
    assert.equal(events.at(-1),null,'old inference cannot redraw after page removal');
    advance(); await resolve(null);
    assert.equal(preview.cornersFor(capture()),null);
    video.tone = 175; advance(); await resolve({corners:points});
    assert.deepEqual(events.at(-1),points);
    doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(events.at(-1),null);
    doc.hidden = false; advance();
    preview.stop(); await resolve({corners:points});
    assert.equal(events.at(-1),null,'late result must not render after leaving camera');

    let shots = 0, sharp = false;
    const statuses = [];
    const priorScene = new Uint8Array(24*32).fill(video.tone);
    video.currentTime = 0;
    const automatic = watchLivePage(video, () => new Promise(done => pending.push(done)),
      (_, __, duplicate) => statuses.push(duplicate), {
        previousCameraScene:priorScene, isSharp:()=>sharp, onAutoCapture:()=>shots++,
      });
    try {
      const read = async (count, corners=points) => {
        for (let i=0;i<count;i++) {
          await resolve({corners});
          video.currentTime += .13; advance();
        }
      };
      sharp = true; await read(9);
      assert.equal(shots,0,'the continuous camera never duplicates a stationary previous page');
      assert.equal(statuses.at(-1),true);
      video.tone = 95; sharp = false;
      await read(9);
      assert.equal(shots,0,'blurred text cannot trigger a shutter');
      sharp = true;
      await read(1);
      doc.hidden=true; doc.dispatchEvent(new Event('visibilitychange'));
      await resolve({corners:points});
      doc.hidden=false; doc.dispatchEvent(new Event('visibilitychange')); advance();
      await read(1);
      assert.equal(shots,0,'observations before backgrounding cannot complete a new capture');
      const shifted = points.map(p=>({...p,x:p.x+.045}));
      for (let i=0;i<8;i++) await read(1,i%2 ? points : shifted);
      assert.equal(shots,0,'moving corners cannot trigger');
      await read(1);
      assert.equal(shots,0,'back-to-back sharp frames alone can be a repeated camera exposure');
      await read(1);
      assert.equal(shots,1,'a sharp sheet that remains in place across the short settle interval fires');
      await read(10);
      assert.equal(shots,1,'one shutter per capture session');
      assert.equal(automatic.shutterSignature().scene[0],95);
    } finally { automatic.stop(); }

    video.tone = 196;
    video.form = 1;
    let frameListener, canceled;
    video.requestVideoFrameCallback = callback => { frameListener = callback; return 17; };
    video.cancelVideoFrameCallback = id => { canceled = id; };
    const captureOutcome = [false, true];
    let attempts = 0;
    const retry = watchLivePage(video, () => new Promise(done => pending.push(done)), () => {}, {
      isSharp:()=>true, onAutoCapture:async () => captureOutcome[attempts++],
    });
    const reading = async (result, {ticks=1, fresh=true}={}) => {
      // Timer probes continue while a mobile detector is processing earlier pixels.
      if (fresh) frameListener();
      for (let i=1; i<ticks; i++) advance();
      await resolve(result);
      await Promise.resolve();
      await Promise.resolve();
      advance();
    };
    let pageSignature;
    try {
      // Old pending work was canceled when the previous preview closed.
      if (pending.length === 2) await resolve(null);
      for (let i=0; i<10; i++) {
        video.currentTime += .13; // Timeline can advance without presenting a new camera frame.
        await reading({corners:points}, {fresh:false});
      }
      assert.equal(attempts,0,'multiple reads of one frozen video frame never capture');
      for (let i=0; i<12; i++) await reading({corners:points}, {ticks:5});
      assert.equal(attempts,2,'a rejected capture retries on fresh frames despite a stalled currentTime and 520ms inference');
      pageSignature = retry.shutterSignature();
      assert.equal(pageSignature.scene[0],196);
      assert.ok(pageSignature.print.length > 24*32);
    } finally {retry.stop();}
    assert.equal(canceled,17);

    let nextShots = 0, outline;
    const continuous = watchLivePage(video, () => new Promise(done => pending.push(done)),
      (...args) => {outline=args;}, {isSharp:()=>true, onAutoCapture:()=>nextShots++, previousCameraScene:pageSignature});
    try {
      await resolve(null); // Canceled retry preview's final in-flight callback.
      for (let i=0; i<12; i++) await reading({corners:points});
      assert.equal(nextShots,0,'a settled sheet is never rearmed by a timer');
      assert.equal(outline[2],true);
      video.form = 2;
      for (let i=0; i<10; i++) await reading({corners:points,clipped:true});
      assert.equal(nextShots,0,'a clipped sheet cannot trigger a shutter');
      assert.equal(outline[3],true,'a visible partial sheet can still guide the driver');
      assert.equal(continuous.cornersFor(capture()),null);
      assert.equal(continuous.shutterSignature().print,null);
      for (let i=0; i<9; i++) await reading({corners:points});
      assert.equal(nextShots,1,'a changed barcode unlocks a full sheet at the same location and exposure');
    } finally {continuous.stop();}

    video.form = 3;
    const reference = watchLivePage(video, async () => ({corners:points}), () => {});
    await Promise.resolve();
    const smallBarcode = reference.shutterSignature();
    reference.stop();
    video.form = 4;
    let barcodeShots = 0;
    const lastPage = watchLivePage(video, () => new Promise(done => pending.push(done)), () => {}, {
      isSharp:()=>true, onAutoCapture:()=>barcodeShots++, previousCameraScene:smallBarcode,
    });
    try {
      await resolve(null); // Canceled continuous preview.
      for (let i=0; i<10; i++) await reading({corners:points});
      assert.equal(barcodeShots,1,'a narrow shifted barcode on an otherwise exactly registered form counts as a new page');
    } finally {lastPage.stop();}


  } finally {
    preview.stop(); t.mock.timers.reset();
    for (const [key, descriptor] of [['document',previousDocument],['performance',previousClock]]) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  }
});

test('MyLoad waits for visible, focused, steady camera frames without delaying manual review', async t => {
  let now = 0, sharp = true, nearShutterBlur = false, reading;
  const points = [{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
  let grid=false, coarseDark=false, changedPage=false;
  function pixels(width,height){
    const data=new Uint8ClampedArray(width*height*4).fill(185);
    if(grid && width===24 && coarseDark)data.fill(149);
    if(grid && width!==24){
      const end=changedPage?103:62;
      for(let y=26;y<136;y+=10)for(let x=22;x<end;x++){
        const off=4*(y*width+x);
        data.fill(14,off,off+3);
      }
    }
    return {width,height,data};
  }
  const doc = Object.assign(new EventTarget(), {hidden:false,createElement:() => ({
    getContext:() => ({
      drawImage() {},
      getImageData:(x,y,width,height) => pixels(width,height),
    }),
  })});
  const video = Object.assign(new EventTarget(), {videoWidth:120,videoHeight:160,readyState:3,paused:false,currentTime:0});
  const saved = ['document','performance'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true});
  Object.defineProperty(globalThis,'performance',{value:{now:()=>now},configurable:true});
  t.mock.timers.enable({apis:['setTimeout']});
  const shots = [];
  let preview, report;
  const start = async (previousCameraScene,options={}) => {
    preview?.stop();
    reading = {corners:points};
    sharp = true;
    nearShutterBlur = false;
    preview = watchLivePage(video, async sample => { measured = sample; return reading; }, (...event) => { report = event; }, {
      assistCapture:true, previousCameraScene,
      isSharp:sample => sharp && (!nearShutterBlur || sample === measured),
      onAutoCapture:() => shots.push(now),...options,
    });
    await Promise.resolve();
  };
  let measured;
  const step = async (ms=130, fresh=true) => {
    now += ms;
    if (fresh) video.currentTime += ms/1000;
    t.mock.timers.tick(ms);
    await Promise.resolve();
    await Promise.resolve();
  };
  const hold = async n => { for(let i=0;i<n;i++) await step(); };
  try {
    video.paused = true;
    await start();
    await hold(15);
    video.paused = false;
    await step();
    const openedAt = now;
    await hold(12);
    assert.ok(report[5] > .9 && report[5] < 1, 'hold bar advances during warmup');
    assert.deepEqual(shots, []);
    assert.equal(preview.cornersFor({width:120,height:160})?.length,4,'manual shutter still has corners');
    await step();
    assert.deepEqual(shots, [openedAt+1690], 'warmup and hold run together after video starts');
    await hold(12);
    assert.equal(shots.length,1,'one shot per session');

    await start(new Uint8Array(24*32).fill(185));
    await hold(12);
    assert.equal(report[2],true,'the previous scene is locked');
    await start(new Uint8Array(24*32).fill(20));
    await hold(5);
    assert.equal(shots.length,1);
    await step();
    assert.equal(shots.length,2,'next page needs just 700ms of continuous stability');

    await start();
    for(let i=0;i<18;i++) await step(130,false);
    assert.equal(shots.length,2,'a frozen exposure cannot complete a hold');
    await step(600);
    await step(600);
    assert.equal(shots.length,2,'two fresh frames are insufficient');
    await step(600);
    assert.equal(shots.length,3,'slow inference can still provide three distinct fresh samples');
    await start();
    for(let i=1;i<=20;i++){
      reading = {corners:points.map(p=>({x:.5+(p.x-.5)*(1-i*.006),y:.5+(p.y-.5)*(1-i*.006)}))};
      await step();
    }
    assert.equal(shots.length,3,'gradual zoom resets the hold before it can fire');
    reading = {corners:points.map(p=>({...p,x:p.x-.09}))};
    await hold(9);
    assert.equal(report[3],true,'a page too close to the edge needs adjustment');
    reading = {corners:points};
    await hold(6);
    sharp = false;
    await step();
    sharp = true;
    await hold(7);
    assert.equal(shots.length,3,'blur resets an otherwise steady hold');
    await step();
    assert.equal(shots.length,4,'after the blur, a full 900ms hold is required');
    await start();
    nearShutterBlur = true;
    await hold(14);
    assert.equal(shots.length,4,'loss of focus during prediction blocks the final shutter');
    nearShutterBlur = false;
    await hold(7);
    assert.equal(shots.length,5,'focus recovery permits a fresh hold');
    await start(undefined,{holdDurationMs:1200});
    await hold(15);
    assert.equal(shots.length,5,'driver mode gives two seconds to position a page before its first capture');
    await step();
    assert.equal(shots.length,6,'the explicit 1200ms hold eventually captures a stable page');
    await start(undefined,{holdDurationMs:1200,onAutoCapture:undefined});
    await hold(25);
    assert.equal(shots.length,6,'manual mode keeps detecting edges without triggering a shutter');
    assert.equal(preview.cornersFor({width:120,height:160})?.length,4,'manual shutter retains current detected corners');
    await start(undefined,{holdDurationMs:750});
    await hold(8);
    assert.equal(shots.length,6,'short driver hold still waits for initial camera stabilization');
    await hold(3);
    assert.equal(shots.length,7,'stable focused paperwork captures sooner than the old two-second warmup');
    await start(undefined,{holdDurationMs:750});
    nearShutterBlur=true;
    await hold(18);
    assert.equal(shots.length,7,'faster driver mode still rejects focus loss at shutter');
    nearShutterBlur=false;
    await hold(9);
    assert.equal(shots.length,8,'a fresh sharp hold captures after focus recovers');

    const handheld={holdDurationMs:450};
    const move=(x,y=0)=>({corners:points.map(p=>({x:p.x+x,y:p.y+y}))});
    const tremor=async n=>{
      for(let i=0;i<n;i++){
        reading=move(i%2 ? -.012 : .012,i%2 ? -.006 : .006);
        await step();
      }
    };
    await start(undefined,handheld);
    const started=now;
    await tremor(5);
    assert.equal(shots.length,8,'first shot still waits for the lens to settle');
    await tremor(9);
    assert.deepEqual(shots.slice(8),[started+780],'small shared corner jitter captures once');
    await start(undefined,handheld);
    for(let i=0;i<16;i++){
      reading=move(i%2 ? -.035 : .035);
      await step();
    }
    for(let i=0;i<16;i++){
      reading=move(-.05+i*.006);
      await step();
    }
    for(let i=0;i<16;i++){
      reading={corners:points.map(p=>({x:.5+(p.x-.5)*(1-i*.006),y:.5+(p.y-.5)*(1-i*.006)}))};
      await step();
    }
    assert.equal(shots.length,9,'a swing, directional pan or gradual zoom must settle');
    for(const scene of [{multipleSheets:true},{corners:points,clipped:true},move(-.089),null]){
      reading=scene;
      await hold(10);
    }
    assert.equal(shots.length,9,'rejects ambiguous, clipped and missing outlines');
    nearShutterBlur=true;
    await tremor(12);
    assert.equal(shots.length,9,'the shutter checks current focus despite accepted jitter');
    nearShutterBlur=false;
    await tremor(6);
    assert.equal(shots.length,10,'a sharp page recovers');
    await start(new Uint8Array(24*32).fill(185),handheld);
    await tremor(12);
    assert.equal(shots.length,10,'a locked previous sheet is not captured twice');
    await start(undefined,handheld);
    for(let i=0;i<12;i++) await step(130,false);
    assert.equal(shots.length,10,'frozen video cannot finish the shorter hold');
    await start(undefined,{...handheld,onAutoCapture:undefined});
    await tremor(12);
    assert.equal(shots.length,10,'manual mode does not fire');
    assert.equal(preview.cornersFor({width:120,height:160})?.length,4);
    // A ruled form can alias on a 24x32 scene probe while its page-relative
    // text stays put. A real change to that text must still restart the hold.
    grid=true;
    const sheet=async change=>{
      for(let i=0;i<14;i++){
        reading=move(i%2 ? -.001 : .001);
        coarseDark=i%2===1;
        changedPage=change && coarseDark;
        await step();
      }
    };
    await start(undefined,handheld);
    await sheet(true);
    assert.equal(shots.length,10,'different printed pages never build a shared hold');
    await start(undefined,handheld);
    await sheet(false);
    assert.equal(shots.length,11,'matching fine lines survive sub-percent probe jitter');
    grid=false;
    await start(undefined,handheld);
    for(let i=0;i<14;i++){
      reading=move([0,.009,0,-.009][i%4]);
      await step();
    }
    assert.equal(shots.length,12,'two steps before reversing direction are not a sustained pan');
  } finally {
    preview?.stop();
    t.mock.timers.reset();
    for(const [key,descriptor] of saved){
      if(descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  }
});
