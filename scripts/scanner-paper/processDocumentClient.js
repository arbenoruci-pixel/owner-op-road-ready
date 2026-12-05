import {processDocument} from './processDocumentV110330.js';

// A worker owns each bounded photo job and releases its pixels on completion.
// Unsupported worker/canvas implementations use the same local engine.
export async function processDocumentClient(file,source,capture=null) {
  // Confirm the four physical edges on the exact selected exposure. Only the
  // compact result is passed to the native OCR worker or its fallback.
  if (capture?.method === 'live-page-frame') {
    const {readLiveFileBoundary} = await import('../../../../../app/operator/podPageClient.js');
    const liveBoundary = await readLiveFileBoundary(file, capture);
    capture = {...capture, liveBoundary};
  }
  if(typeof Worker==='undefined'||typeof OffscreenCanvas==='undefined'||typeof createImageBitmap==='undefined')return processDocument(file,source,capture);
  let worker,timer;
  try {
    return await new Promise((resolve,reject)=>{
      worker=new Worker(new URL('./documentProcessingWorkerV110330.js',import.meta.url),{type:'module'});
      timer=setTimeout(()=>reject(new Error('Photo worker timed out')),20000);
      worker.onmessage=event=>event.data.ok?resolve(event.data.value):reject(new Error(event.data.error));
      worker.onerror=()=>reject(new Error('Photo worker unavailable'));
      worker.postMessage({file,source,capture});
    });
  }catch{
    worker?.terminate();clearTimeout(timer);
    return await processDocument(file,source,capture);
  }finally{worker?.terminate();clearTimeout(timer);}
}
