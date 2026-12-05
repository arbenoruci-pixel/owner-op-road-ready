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
  } finally {
    preview.stop(); t.mock.timers.reset();
    for (const [key, descriptor] of [['document',previousDocument],['performance',previousClock]]) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  }
});
