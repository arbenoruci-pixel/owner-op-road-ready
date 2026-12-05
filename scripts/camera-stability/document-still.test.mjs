import test from 'node:test';
import assert from 'node:assert/strict';
import {takeDocumentStill,verifiedDocumentStill} from '../scanner-paper/documentStill.js';

test('larger still must share the frozen page, fine detail, field of view and orientation',t=>{
  const w=180, h=240;
  const scan=(pixel)=>{
    const data=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)data.fill(pixel(x,y),(y*w+x)*4,(y*w+x+1)*4);
    return {width:w,height:h,data};
  };
  const print=(x,y)=>x<12||x>w-12||y<16||y>h-16 ? 34 : y%15<2&&x%27>2 ? 50 : 210;
  let sampled;
  const doc={createElement:()=>({getContext:()=>({
    drawImage(source){sampled=source.sample;},getImageData(){return sampled;},
  })})};
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true});
  t.after(()=>delete globalThis.document);
  const frame={width:w,height:h,sample:scan(print)};
  const photo={naturalWidth:2*w,naturalHeight:2*h,sample:frame.sample};
  const corners=[{x:.06,y:.06},{x:.94,y:.06},{x:.94,y:.94},{x:.06,y:.94}];
  assert.ok(verifiedDocumentStill(frame,photo,corners));
  assert.equal(verifiedDocumentStill(frame,{...photo,naturalWidth:w,naturalHeight:h},corners),false);
  assert.equal(verifiedDocumentStill(frame,{...photo,naturalWidth:2*h,naturalHeight:2*w},corners),false);
  assert.equal(verifiedDocumentStill(frame,{...photo,sample:scan((x,y)=>print(x,y+5))},corners),false);
  assert.equal(verifiedDocumentStill(frame,{...photo,sample:scan((x,y)=>
    (print(x,y-2)+print(x,y-1)+print(x,y)+print(x,y+1)+print(x,y+2))/5)},corners),false);
});

test('cameras without a native still keep the synchronous video frame',async()=>{
  assert.equal(await takeDocumentStill({readyState:'live'}, {}, [], ()=>true),null);
});
