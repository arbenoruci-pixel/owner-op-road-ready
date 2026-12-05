import assert from 'node:assert/strict';
import test from 'node:test';
import {watchLivePage} from './livePagePreview.js';

test('live corners follow the current sheet, clear on motion and bind only to matching shutter pixels', async t => {
  let now = 0;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousClock = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const doc = Object.assign(new EventTarget(), {hidden:false,createElement:() => {
    let tone;
    const context = {
      drawImage(source) { tone = source.tone; },
      getImageData(x, y, width, height) { return {width, height, data:new Uint8ClampedArray(width * height * 4).fill(tone)}; },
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
      assert.equal(shots,0,'Add page never automatically duplicates a stationary previous page');
      assert.equal(statuses.at(-1),true);
      video.tone = 95; sharp = false;
      await read(9);
      assert.equal(shots,0,'blurred text cannot trigger a shutter');
      sharp = true;
      await read(3);
      doc.hidden=true; doc.dispatchEvent(new Event('visibilitychange'));
      await resolve({corners:points});
      doc.hidden=false; doc.dispatchEvent(new Event('visibilitychange')); advance();
      await read(3);
      assert.equal(shots,0,'observations before backgrounding cannot complete a new capture');
      const shifted = points.map(p=>({...p,x:p.x+.045}));
      for (let i=0;i<8;i++) await read(1,i%2 ? points : shifted);
      assert.equal(shots,0,'moving corners cannot trigger');
      await read(9);
      assert.equal(shots,1,'a new sharp stable page automatically fires');
      await read(10);
      assert.equal(shots,1,'one shutter per capture session');
      assert.equal(automatic.shutterSignature()[0],95);
    } finally { automatic.stop(); }
  } finally {
    preview.stop(); t.mock.timers.reset();
    for (const [key, descriptor] of [['document',previousDocument],['performance',previousClock]]) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  }
});
