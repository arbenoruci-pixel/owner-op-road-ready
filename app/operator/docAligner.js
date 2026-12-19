// Only static program/model assets are cached. Frames are processed by a local worker.
const root='/operator/doc-aligner/';
const runtime=root+'ort-1.21.0/';
const model='/scanner-models/docaligner-lc100-f4117b78.onnx';
const cacheName='myload-doc-aligner-lc100-v1';
let engine=null, queue=Promise.resolve(), idleTimer, retryAfter=0;
let pendingPredictions=0;

let preparingAssets;
export function prepareDocAlignerAssets(){
  if(typeof window==='undefined'||navigator.onLine===false)return Promise.resolve(false);
  if(preparingAssets)return preparingAssets;
  preparingAssets=(async()=>{
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
    try{
      const cache=await globalThis.caches?.open(cacheName);
      if(!cache)return false;
      const paths=[root+'predict-v1.mjs',runtime+'ort.wasm.min.mjs',runtime+'ort-wasm-simd-threaded.mjs',runtime+'ort-wasm-simd-threaded.wasm',model];
      let index=0;
      await Promise.all(Array.from({length:2},async()=>{while(index<paths.length){const path=paths[index++];await asset(path,cache,controller.signal);}}));
      return true;
    }catch{return false;}
    finally{clearTimeout(timer);preparingAssets=null;}
  })();
  return preparingAssets;
}

async function asset(url,cache,signal){
  const cached=await cache?.match(url).catch(()=>null);
  if(cached)return cached.arrayBuffer();
  if(globalThis.navigator?.onLine===false)throw Error('Scanner asset not cached');
  const response=await fetch(url,{signal,cache:'force-cache',credentials:'same-origin'});
  if(!response.ok || response.headers.get('Content-Type')?.includes('text/html'))throw Error('Missing scanner asset');
  if(cache)await cache.put(url,response.clone()).catch(()=>{});
  return response.arrayBuffer();
}

function stopEngine(){
  clearTimeout(idleTimer);
  if(engine){
    clearTimeout(engine.deadline);
    engine.controller.abort();
    engine.worker?.terminate();
    for(const url of engine.urls)URL.revokeObjectURL(url);
    engine=null;
  }
}

function call(worker,message,transfer=[]){
  return new Promise((resolve,reject)=>{
    worker.onmessage=e=> e.data.error ? reject(Error('Scanner unavailable')) : resolve(e.data.value);
    worker.onerror=()=>reject(Error('Scanner worker unavailable'));
    worker.onmessageerror=()=>reject(Error('Invalid scanner response'));
    worker.postMessage(message,transfer);
  });
}

async function open(state){
  let cache=null;
  try{cache=await globalThis.caches?.open(cacheName);}catch{}
  const load=path=>asset(path,cache,state.controller.signal);
  const [source,library,glue,wasm,weights]=await Promise.all([
    load(root+'predict-v1.mjs'),load(runtime+'ort.wasm.min.mjs'),load(runtime+'ort-wasm-simd-threaded.mjs'),
    load(runtime+'ort-wasm-simd-threaded.wasm'),load(model),
  ]);
  const sum=await crypto.subtle.digest('SHA-256',weights);
  const hash=Array.from(new Uint8Array(sum),v=>v.toString(16).padStart(2,'0')).join('');
  if(hash!=='f4117b786e3a18470f3865c93f3c2bd69d9b998edd60f385574a5c665e79594e'){
    await cache?.delete(model).catch(()=>{});
    throw Error('Unexpected scanner model');
  }
  if(state.controller.signal.aborted)throw Error('Scanner cancelled');
  const url=(bytes,type='application/javascript')=>{
    const value=URL.createObjectURL(new Blob([bytes],{type}));
    state.urls.push(value);
    return value;
  };
  state.worker=new Worker(url(source),{type:'module',name:'myload-page-corners'});
  await call(state.worker,{type:'init',runtimeUrl:url(library),glueUrl:url(glue),wasmUrl:url(wasm,'application/wasm'),model:weights},[weights]);
}

function startEngine(){
  const state={worker:null,urls:[],controller:new AbortController(),initialized:false};
  engine=state;
  state.ready=Promise.race([
    open(state),
    new Promise((_,reject)=>{state.deadline=setTimeout(()=>reject(Error('Scanner download timed out')),90_000);}),
  ]).then(()=>{
    state.initialized=true;
    if(engine===state)idleTimer=setTimeout(stopEngine,45_000);
    return true;
  }).catch(()=>{
    if(engine===state){stopEngine();retryAfter=Date.now()+(globalThis.navigator?.onLine===false?3000:60_000);}
    return false;
  }).finally(()=>clearTimeout(state.deadline));
  return state;
}

async function waitAtMost(promise,milliseconds,timeoutValue){
  let timer;
  try{
    return await Promise.race([promise,new Promise(resolve=>{
      timer=setTimeout(()=>resolve(timeoutValue),milliseconds);
    })]);
  }finally{clearTimeout(timer);}
}

async function predict(image){
  if(typeof Worker==='undefined' || Date.now()<retryAfter)return null;
  if(!Number.isInteger(image?.width) || !Number.isInteger(image.height) || image.width<2 || image.height<2 ||
    image.width*image.height>4_000_000 || image.data?.length!==4*image.width*image.height)return null;
  const cold=!engine, state=engine || startEngine();
  // Let a slow first download finish in the background for the following page;
  // the current page always returns to the ordinary review screen promptly.
  if(!state.initialized && !await waitAtMost(state.ready,cold?4500:500,false))return null;
  if(state!==engine)return null;
  clearTimeout(idleTimer);
  try{
    const timeout=Symbol('timeout');
    const result=await waitAtMost(call(state.worker,{type:'predict',image}),3500,timeout);
    if(result===timeout)throw Error('Scanner timed out');
    return result;
  }catch{
    stopEngine();retryAfter=Date.now()+60_000;
    return null;
  }finally{
    if(state===engine)idleTimer=setTimeout(stopEngine,45_000);
  }
}

export function predictDocCorners(imageData){
  pendingPredictions++;
  const next=queue.then(()=>predict(imageData)).finally(()=>{pendingPredictions--;});
  queue=next.catch(()=>null);
  return next;
}

export function warmDocAligner(){
  if(typeof Worker==='undefined' || Date.now()<retryAfter)return;
  if(!engine)startEngine();
}

// Keep initialized weights briefly between pages. Never start the model
// for an easy page, and release on scanner close or after the short review.
export function releaseLiveDocAligner(keepWarm=false){
  if(pendingPredictions)return;
  if(keepWarm && engine?.initialized){
    clearTimeout(idleTimer);
    idleTimer=setTimeout(stopEngine,12_000);
  }else stopEngine();
}

// The next live frame is always a better input than a frame queued while the
// model was loading or processing a still. Stills keep their existing priority.
export function predictLiveDocCorners(imageData){
  warmDocAligner();
  if(!engine?.initialized || pendingPredictions)return Promise.resolve(null);
  return predictDocCorners(imageData);
}
