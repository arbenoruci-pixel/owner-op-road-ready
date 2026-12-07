// Build a disposable mail copy. The reviewed packet and the filed originals
// stay untouched. Photos are rendered one at a time to limit iPhone memory.
const failed='Could not safely reduce this PDF. Use the original packet.';
const unchanged='This PDF is already compact. Use the original packet.';
const check=signal=>{if(signal?.aborted)throw new DOMException('Canceled','AbortError');};

async function photoCopy(page,ops,signal,longEdge,quality){
  // Keep every native text layer (including invisible OCR), drawing, form
  // annotation and signature intact. Only plain image sheets are flattened.
  const {fnArray}=await page.getOperatorList();
  if(!fnArray.some(n=>n===ops.paintImageXObject||n===ops.paintInlineImageXObject)||
    fnArray.some(n=>n===ops.beginText||n===ops.constructPath||n===ops.beginAnnotation||n===ops.shadingFill)||
    page.userUnit!==1)return null;
  check(signal);
  // Render unrotated, then retain the original MediaBox, CropBox and /Rotate.
  const base=page.getViewport({scale:1,rotation:0});
  const scale=longEdge/Math.max(base.width,base.height);
  const viewport=page.getViewport({scale,rotation:0});
  if(!Number.isFinite(scale)||scale<=0||Math.min(viewport.width,viewport.height)<64)return null;
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  try{
    const canvasContext=canvas.getContext('2d',{alpha:false});
    const render=page.render({canvasContext,viewport,background:'#fff'});
    const cancel=()=>render.cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    try{await render.promise;}finally{signal?.removeEventListener('abort',cancel);}
    check(signal);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(!blob?.size||blob.type!=='image/jpeg')throw Error(failed);
    return {blob,view:page.view};
  }finally{canvas.width=canvas.height=1;}
}

export async function compactInvoicePacket(file,{signal,maxBytes=2883584}={}){
  check(signal);
  if(!file?.size||file.type!=='application/pdf')throw Error(failed);
  const [{PDFDocument},pdfjs]=await Promise.all([import('pdf-lib'),import('pdfjs-dist/build/pdf.mjs')]);
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
  const source=await PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});
  const count=source.getPageCount();
  if(count<2||!source.getTitle()||!source.getAuthor()||!source.getSubject())throw Error(failed);
  // Try the original quality first. Render each retry from the source, never
  // from a previous JPEG. Stop at a legibility floor and keep manual sharing.
  for(const [longEdge,quality] of [[1920,.84],[1600,.76],[1440,.70]]){
    check(signal);
    const bytes=await renderCopy({file,source,count,PDFDocument,pdfjs,signal,longEdge,quality});
    if(bytes.length<=maxBytes&&bytes.length<file.size)
      return new File([bytes],file.name,{type:'application/pdf'});
  }
  throw Error(unchanged);
}

async function renderCopy({file,source,count,PDFDocument,pdfjs,signal,longEdge,quality}){
  const output=await PDFDocument.create();
  output.setAuthor(source.getAuthor());
  output.setTitle(source.getTitle());
  output.setSubject(source.getSubject());
  check(signal);
  const task=pdfjs.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,stopAtErrors:true});
  const images=new Map(),kept=[0];
  try{
    const pdf=await task.promise;
    if(pdf.numPages!==count)throw Error(failed);
    for(let i=1;i<count;i++){
      check(signal);
      const page=await pdf.getPage(i+1);
      try{
        const copy=source.getPage(i).node.Annots()?.size()?null:await photoCopy(page,pdfjs.OPS,signal,longEdge,quality);
        if(copy)images.set(i,copy);
        else kept.push(i);
      }finally{page.cleanup();}
    }
  }catch(error){check(signal);throw Error(failed,{cause:error});}
  finally{await task.destroy().catch(()=>{});}
  check(signal);
  if(!images.size)throw Error(unchanged);
  // One copy context preserves resources shared by unmodified pages.
  const originals=await output.copyPages(source,kept);
  let at=0;
  for(let i=0;i<count;i++){
    check(signal);
    if(!images.has(i)){output.addPage(originals[at++]);continue;}
    const {blob,view:[x,y,right,top]}=images.get(i);
    const original=source.getPage(i),media=original.getMediaBox(),crop=original.getCropBox();
    const page=output.addPage([media.width,media.height]);
    page.setMediaBox(media.x,media.y,media.width,media.height);
    page.setCropBox(crop.x,crop.y,crop.width,crop.height);
    page.setRotation(original.getRotation());
    const image=await output.embedJpg(await blob.arrayBuffer());
    page.drawImage(image,{x,y,width:right-x,height:top-y});
    images.delete(i);
  }
  if(output.getPageCount()!==count)throw Error(failed);
  const bytes=await output.save();
  check(signal);
  return bytes;
}
