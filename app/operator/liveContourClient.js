import {measureLiveContour} from './liveContourMeasure.js';

// One frame is in flight. Busy callers skip a frame instead of accumulating
// old camera pixels. A worker failure is paced and cannot create a restart loop.
export function createLiveContourReader({
  workerFactory=()=>new Worker(new URL('./liveContourWorker.js',import.meta.url),{type:'module',name:'myload-live-paper'}),
  supported=()=>typeof Worker!=='undefined',measure=measureLiveContour,now=Date.now,
  timeoutMs=1800,idleMs=10_000,fallbackCadence=typeof document==='undefined'?0:300,
}={}) {
  let worker,pending,idleTimer,sequence=0,epoch=0,retryAfter=0,lastFallback=-Infinity;
  function terminate() {clearTimeout(idleTimer);worker?.terminate();worker=null;}
  function stop() {
    epoch++;
    terminate();
    if(pending){const item=pending;pending=null;clearTimeout(item.timer);item.resolve(null);}
    lastFallback=-Infinity;
  }
  async function fallback(image,documentProfile) {
    if(now()-lastFallback<fallbackCadence) return null;
    lastFallback=now();
    const started=epoch;
    // Unsupported/blocked workers still yield to taps before bounded analysis.
    await new Promise(resolve=>setTimeout(resolve,0));
    if(started!==epoch)return null;
    return measure(image,documentProfile);
  }
  async function read(image,documentProfile=false) {
    if(pending)return null;
    if(!supported()||now()<retryAfter)return fallback(image,documentProfile);
    clearTimeout(idleTimer);
    try {
      worker ||= workerFactory();
      const id=++sequence;
      const value=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Camera analysis timed out')),timeoutMs);
        pending={id,resolve,reject,timer};
        worker.onmessage=({data})=>{
          if(data?.id!==id||pending?.id!==id)return;
          data.error?reject(Error('Camera analysis unavailable')):resolve(data.value);
        };
        worker.onerror=worker.onmessageerror=()=>reject(Error('Camera analysis unavailable'));
        // Keep the caller's exposure for sharpness, print and shutter binding.
        const pixels=new Uint8ClampedArray(image.data);
        worker.postMessage({id,width:image.width,height:image.height,pixels,documentProfile},[pixels.buffer]);
      }).finally(()=>{
        if(pending?.id===id){clearTimeout(pending.timer);pending=null;}
      });
      if(worker)idleTimer=setTimeout(terminate,idleMs);
      return value;
    } catch {
      terminate();retryAfter=now()+30_000;
      return fallback(image,documentProfile);
    }
  }
  return {read,stop};
}
