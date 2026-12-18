import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareDocumentCamera,selectPaperExposure,sharperVideoExposure,takeDocumentStill,verifiedDocumentStill} from '../scanner-paper/documentStill.js';

test('larger still must share the frozen page, fine detail, field of view and orientation',async t=>{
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
  assert.ok(verifiedDocumentStill(frame,{...photo,sample:scan((x,y)=>print(x,y-1))},corners),
    'consistent one-pixel motion between exposures');
  const softer=scan((x,y)=>(print(x,y-1)+3*print(x,y)+print(x,y+1))/5);
  assert.ok(verifiedDocumentStill({...frame,sample:softer},{...photo,naturalWidth:w,naturalHeight:h},corners),
    'a same-size still qualifies when its document strokes are measurably sharper');
  let pauses=0,plays=0,selected=0,requested=0;
  const video={videoWidth:w,videoHeight:h,sample:frame.sample,
    requestVideoFrameCallback(fn){requested++;queueMicrotask(fn);return 7;},
    cancelVideoFrameCallback(){},pause(){pauses++;},play(){plays++;}};
  const softFrame={...frame,sample:softer,getContext:()=>({drawImage(){selected++;}})};
  assert.deepEqual(await sharperVideoExposure(video,softFrame,corners,performance.now()+1000,()=>true),corners);
  assert.equal(selected,1);
  video.sample=scan((x,y)=>print(x,y-9));
  assert.equal(await sharperVideoExposure(video,softFrame,corners,performance.now()+1000,()=>true),null);
  assert.equal(pauses,2);assert.equal(plays,2);
  assert.equal(await sharperVideoExposure(video,softFrame,corners,performance.now()-1,()=>true),null);
  assert.equal(requested,2);
  assert.equal(selected,1);
  assert.equal(verifiedDocumentStill(frame,{...photo,naturalWidth:2*h,naturalHeight:2*w},corners),false);
  assert.equal(verifiedDocumentStill(frame,{...photo,sample:scan((x,y)=>print(x,y+5))},corners),false);
  assert.equal(verifiedDocumentStill(frame,{...photo,sample:scan((x,y)=>
    (print(x,y-2)+print(x,y-1)+print(x,y)+print(x,y+1)+print(x,y+2))/5)},corners),false);
});

test('cameras without a native still keep the synchronous video frame',async()=>{
  assert.equal(await takeDocumentStill({readyState:'live'}, {}, [], ()=>true),null);
});

test('paper auto ranks three fresh exposures against the shutter and rejects changed print',async t=>{
  const width=180,height=240;
  const corners=[{x:.05,y:.05},{x:.95,y:.05},{x:.95,y:.95},{x:.05,y:.95}];
  function ink(contrast,changed=false){
    const data=new Uint8ClampedArray(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const row=changed&&y>212&&x>20&&x<42 ? y+3 : y;
      const i=4*(y*width+x);
      data.fill(row%12<2&&x%17>1?240-contrast:240,i,i+4);
    }
    return {data,width,height};
  }
  const page=ink(150);
  const exposure=(contrast,changed=false)=>({page:changed?ink(150,true):page,fine:ink(contrast)});
  // All unchanged frames look equally crisp at preview size. The original
  // resolution exposes the real differences in small print.
  let sampled;
  const doc={createElement:()=>({getContext:()=>({
    drawImage(source,...args){sampled=args.length===8?source.fine:source.page;},getImageData(){return sampled;},
  })})};
  Object.defineProperty(globalThis,'document',{value:doc,configurable:true});
  t.after(()=>delete globalThis.document);
  async function capture(exposures,times=[1,2,3],cancel=false){
    let index=0;
    const chosen=[];
    const frame={width,height,...exposure(100),getContext:()=>({drawImage(source){
      chosen.push(index);frame.page=source.page;frame.fine=source.fine;
    }})};
    const video={videoWidth:width,videoHeight:height,
      requestVideoFrameCallback(fn){
        const time=times[index];
        Object.assign(video,exposures[index++]);
        queueMicrotask(()=>fn(0,{mediaTime:time}));
      }};
    const winner=await selectPaperExposure(video,frame,corners,performance.now()+1500,()=>!(cancel&&index));
    assert.deepEqual(winner,chosen.length?corners:null);
    return chosen;
  }
  assert.deepEqual(await capture([exposure(130),exposure(180),exposure(160)]),[1,2]);
  assert.deepEqual(await capture([exposure(70),exposure(190,true),exposure(120)]),[3]);
  assert.deepEqual(await capture([exposure(100),exposure(200),exposure(85)],[1,1,2]),[]);
  assert.deepEqual(await capture([exposure(200)],undefined,true),[]);
});

test('guide prepares the largest supported normal still without a shutter-time capability wait',async t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'ImageCapture');
  let reads=0, options;
  class Camera {
    getPhotoCapabilities(){reads++;return Promise.resolve({imageWidth:{max:4032},imageHeight:{max:3024}});}
    async takePhoto(settings){options=settings;return new Blob([],{type:'image/jpeg'});}
  }
  Object.defineProperty(globalThis,'ImageCapture',{configurable:true,value:Camera});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'ImageCapture',original);else delete globalThis.ImageCapture;});
  const track={readyState:'live'};
  prepareDocumentCamera(track); await Promise.resolve(); prepareDocumentCamera(track);
  assert.equal(await takeDocumentStill(track,{},[],()=>true),null);
  assert.equal(reads,1);
  assert.deepEqual(options,{imageWidth:4032,imageHeight:3024});
});
