import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveContourReader} from '../../app/operator/liveContourClient.js';

const frame=()=>({width:8,height:8,data:new Uint8ClampedArray(8*8*4).fill(137)});
const corners=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];

test('live worker keeps one frame, original pixels and matching request ownership',async()=>{
  const posts=[],worker={postMessage(message,transfer){posts.push({message,transfer});},terminate(){}};
  const reader=createLiveContourReader({workerFactory:()=>worker,supported:()=>true,measure:()=>{throw Error('Must run in worker');}});
  const original=frame(),before=original.data.slice();
  try{
    const first=reader.read(original);
    assert.equal(await reader.read(frame(),true),null,'busy video frames are skipped, never queued');
    assert.equal(posts.length,1);
    assert.notEqual(posts[0].message.pixels.buffer,original.data.buffer,'the worker transfer cannot detach the shutter exposure');
    assert.deepEqual(original.data,before);
    worker.onmessage({data:{id:999,value:{corners:[]}}});
    worker.onmessage({data:{id:posts[0].message.id,value:{corners,method:'paper-contour'}}});
    assert.deepEqual(await first,{corners,method:'paper-contour'});
    const next=reader.read(original,true);
    assert.equal(posts[1].message.documentProfile,true);
    worker.onmessage({data:{id:posts[1].message.id,value:{multipleSheets:true}}});
    assert.deepEqual(await next,{multipleSheets:true},'multiple-sheet safety crosses the worker boundary');
  }finally{reader.stop();}
});

test('worker failure uses paced local geometry and does not repeatedly boot a failed worker',async()=>{
  let clock=0,started=0,measured=0;
  const reader=createLiveContourReader({supported:()=>true,now:()=>clock,fallbackCadence:300,
    workerFactory:()=>{started++;throw Error('Blocked worker');},
    measure:()=>{measured++;return {corners};}});
  try{
    assert.deepEqual(await reader.read(frame()),{corners});
    for(let i=0;i<10;i++)assert.equal(await reader.read(frame()),null);
    assert.equal(started,1);assert.equal(measured,1,'failed workers cannot trigger a UI-thread loop');
    clock=301;assert.deepEqual(await reader.read(frame()),{corners});
    assert.equal(started,1);assert.equal(measured,2);
    clock=30_001;await reader.read(frame());assert.equal(started,2,'one fresh worker attempt after the bounded cooldown');
  }finally{reader.stop();}
});

test('a hung worker releases the frame and leaving camera cancels pending work',async()=>{
  let terminated=0,measured=0;
  const worker={postMessage(){},terminate(){terminated++;}};
  const reader=createLiveContourReader({workerFactory:()=>worker,supported:()=>true,timeoutMs:15,
    measure:()=>{measured++;return {corners};}});
  assert.deepEqual(await reader.read(frame()),{corners});
  assert.equal(terminated,1);assert.equal(measured,1);
  reader.stop();
  const active=createLiveContourReader({workerFactory:()=>worker,supported:()=>true,measure:()=>{throw Error('Closed camera must not run fallback');}});
  const pending=active.read(frame());active.stop();
  assert.equal(await pending,null);
  assert.equal(terminated,2);
});
