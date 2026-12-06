// Only the selected page is decoded at editing resolution. The original PDF
// remains available to copy untouched pages without a rasterization pass.
export async function openScanPages(file) {
  if (file.type.startsWith('image/')) return {count:1,page:async () => file,close(){}};
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({data:await file.arrayBuffer(),isEvalSupported:false});
  const close = () => task.destroy().catch(() => {});
  let pdf;
  try { pdf = await task.promise; }
  catch { await close(); throw Error('Could not open this PDF in the scanner.'); }
  async function render(index,tiny=false) {
    const page=await pdf.getPage(index+1);
    const canvas=document.createElement('canvas');
    try{
      const size=page.getViewport({scale:1});
      const edge=Math.max(size.width,size.height);
      const viewport=page.getViewport({scale:tiny?148/edge:Math.min(3.5,2600/edge)});
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      const canvasContext=canvas.getContext('2d',{alpha:false});
      await page.render({canvasContext,viewport}).promise;
      if(tiny)return canvas.toDataURL('image/jpeg',.83);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob?.size)throw Error('Could not open this page. Try again.');
      return new File([blob],'Page-'+(index+1)+'.png',{type:blob.type});
    }finally{
      canvas.width=canvas.height=1;
      page.cleanup();
    }
  }
  // Thumbnails are disposable, local previews. Serialize page decodes to
  // avoid a burst of high-resolution image allocations on long driver PDFs.
  let queue=Promise.resolve();
  const cache=new Map();
  return {
    count:pdf.numPages, close, page:index=>render(index),
    thumbnail(index,visible){
      const result=queue.then(async()=>{
        if(!visible())return null;
        if(!cache.has(index)){
          cache.set(index,await render(index,true));
          if(cache.size>64)cache.delete(cache.keys().next().value);
        }
        return cache.get(index);
      });
      queue=result.catch(()=>{});
      return result;
    },
  };
}

export async function buildScanCopy(file, count, edits) {
  const {PDFDocument} = await import('pdf-lib');
  const source = file.type === 'application/pdf' ? await PDFDocument.load(await file.arrayBuffer()) : null;
  if (!Number.isInteger(count) || count < 1 || count !== (source?.getPageCount() ?? 1) || !edits.size ||
      [...edits.keys()].some(i => !Number.isInteger(i) || i < 0 || i >= count)) {
    throw Error('Page count changed. Reopen the document before saving.');
  }
  const out = await PDFDocument.create();
  const unchanged = Array.from({length:count},(_,i) => i).filter(i => !edits.has(i));
  // One shared copy context keeps resources shared by multiple pages intact.
  const copied = unchanged.length ? await out.copyPages(source,unchanged) : [];
  let cursor = 0;
  for (let index=0;index<count;index++) {
    if (!edits.has(index)) {
      out.addPage(copied[cursor++]);
      continue;
    }
    const edit = edits.get(index);
    if (!edit?.preview?.size || edit.preview.type !== 'image/jpeg') throw Error('Check page '+(index+1)+' before uploading.');
    const image = await out.embedJpg(await edit.preview.arrayBuffer());
    const original = source?.getPage(index).getSize();
    const edge = original ? Math.max(original.width,original.height) : 792;
    const {width,height} = image.scale(edge/Math.max(image.width,image.height));
    out.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
  }
  const name = file.name.replace(/\.[^.]*$/,'')+'.pdf';
  return new File([await out.save()],name,{type:'application/pdf'});
}
