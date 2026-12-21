import {nativePdfLayout} from '../../packages/smart-reader-core/src/pdfLayout.js';
import {separateWordColumns} from '../../packages/smart-reader-core/src/wordLayout.js';

// Background examples may use one small original and one OCR pass. The caller
// owns scheduling, selection of reviewed examples and disposal of observations.
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_SIDE = 2048;
const MAX_PIXELS = 2_800_000;
let pendingOcr = Promise.resolve();

function scaleFor({width,height}, maxScale) {
  if (![width,height].every(v=>Number.isFinite(v) && v>0)) throw new Error('Invalid page size');
  return Math.min(maxScale, MAX_SIDE/Math.max(width,height), Math.sqrt(MAX_PIXELS/(width*height)));
}

function observation(source, documentId, rows, size) {
  const lines = [];
  let length = 0;
  for (const row of rows) {
    const text = row.text?.replace(/\s+/g,' ').trim();
    const {left,top,width,height,confidence} = row;
    if (!text || ![left,top,width,height].every(Number.isFinite) || left<0 || top<0 ||
        width<=0 || height<=0 || left+width>size.width || top+height>size.height) continue;
    if ((length+=text.length)>32000 || lines.length>=600) return null;
    lines.push({id:'line-'+(lines.length+1),text,
      confidence:Number.isFinite(confidence) && confidence>=0 && confidence<=100 ? confidence/100 : null,
      box:{x:left/size.width,y:top/size.height,width:width/size.width,height:height/size.height}});
  }
  return lines.length ? {id:source,source,sourceImageId:documentId+':page-1:'+source,lines} : null;
}

async function raster(width, height, draw, signal) {
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  try {
    const context = canvas.getContext('2d',{alpha:false});
    context.fillStyle = '#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    await draw(context);
    signal.throwIfAborted();
    const image = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    return image && {image,width:canvas.width,height:canvas.height};
  } finally { canvas.width = canvas.height = 1; }
}

async function photo(file, signal) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = scaleFor(bitmap,1);
    return await raster(bitmap.width*scale,bitmap.height*scale,
      ctx=>ctx.drawImage(bitmap,0,0,ctx.canvas.width,ctx.canvas.height),signal);
  } finally { bitmap.close(); }
}

async function firstPdfPage(file, documentId, signal) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url).href;
  signal.throwIfAborted();
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const task = pdfjs.getDocument({data,isEvalSupported:false,useSystemFonts:true,maxImageSize:16_000_000});
  let page, render, closing;
  const stop = () => {
    render?.cancel();
    closing ??= task.destroy().catch(()=>{});
  };
  signal.addEventListener('abort',stop,{once:true});
  try {
    page = await (await task.promise).getPage(1);
    signal.throwIfAborted();
    const view = page.getViewport({scale:1});
    const content = await page.getTextContent().catch(()=>null);
    signal.throwIfAborted();
    const rows = nativePdfLayout(content,view);
    const native = observation('pdf-text-layer',documentId,rows,
      {width:Math.ceil(view.width),height:Math.ceil(view.height)});
    // A watermark or page number alone is not the text of a scanned BOL.
    if (native?.lines.length>=3 && rows.some(r=>/\d/.test(r.text)) &&
        rows.reduce((n,row)=>n+row.text.length,0)>=35) return {native};
    const viewport = page.getViewport({scale:scaleFor(view,4)});
    const pixels = await raster(viewport.width,viewport.height,context=>{
      render = page.render({canvasContext:context,viewport});
      return render.promise;
    },signal);
    return {pixels};
  } finally {
    signal.removeEventListener('abort',stop);
    page?.cleanup();
    if (!closing) closing = task.destroy().catch(()=>{});
    await closing;
  }
}

async function recognize(pixels, documentId, signal) {
  signal.throwIfAborted();
  // Keep the background queue and worker independent of the foreground
  // scanner. The existing engine downloads static OCR assets on first use.
  const ocr = await import('../../scripts/v110383/webOcr.js?roadready-local-freight');
  signal.throwIfAborted();
  try {
    const pass = await ocr.recognizeDocumentText(pixels.image,{signal,returnLayout:true,pageSegMode:'11'});
    signal.throwIfAborted();
    if (!pass?.lines?.length || pass.lines.length>600 || pass.words?.length>8000) return null;
    if (pass.imageSize && (pass.imageSize.width!==pixels.width || pass.imageSize.height!==pixels.height)) return null;
    return observation('existing-phone-ocr',documentId,separateWordColumns(pass.lines,pass.words,pixels),pixels);
  } finally { await ocr.terminateWebOcr(); }
}

async function read(file, documentId, signal) {
  const prefix = new Uint8Array(await file.slice(0,16).arrayBuffer());
  signal.throwIfAborted();
  const header = String.fromCharCode(...prefix);
  let native,pixels;
  if (header.startsWith('%PDF-')) {
    ({native,pixels} = await firstPdfPage(file,documentId,signal));
  } else if (header.startsWith('\xff\xd8\xff') || header.startsWith('\x89PNG\r\n\x1a\n') ||
      /^RIFF....WEBP/s.test(header) || /^....ftyp(?:heic|heix|mif1|avif)/s.test(header)) {
    pixels = await photo(file,signal);
  }
  signal.throwIfAborted();
  if (pixels) {
    const next = pendingOcr.then(()=>recognize(pixels,documentId,signal));
    pendingOcr = next.then(()=>{},()=>{});
    native = await next;
  }
  return native ? [{id:'page-1',number:1,observations:[native]}] : [];
}

// No document upload, persistence or automatic filing. Unreadable originals
// yield no training example. Cancellation and timeouts remain distinguishable.
export async function localFreightPages(file, {signal,documentId='local-freight',timeoutMs=30000}={}) {
  signal?.throwIfAborted();
  if (!(file instanceof Blob) || !file.size || file.size>MAX_BYTES) return [];
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  const timer = setTimeout(()=>controller.abort(new DOMException('Local scan timed out','TimeoutError')),
    Number.isFinite(timeoutMs) ? Math.max(1,Math.min(timeoutMs,45000)) : 30000);
  try {
    const stopped = new Promise((_,reject)=>controller.signal.addEventListener('abort',
      ()=>reject(controller.signal.reason),{once:true}));
    return await Promise.race([read(file,documentId,controller.signal),stopped]);
  } catch {
    controller.signal.throwIfAborted();
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}
