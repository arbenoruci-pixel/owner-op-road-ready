// Exercise the actual PDF.js worker and browser JPEG encoder, entirely offline.
// Run from the repository root with Playwright and Chromium installed.
import assert from 'node:assert/strict';

const playwright=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const {chromium}=playwright.default||playwright;
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const page=await browser.newPage({serviceWorkers:'block'});
  const origin='http://127.0.0.1:39115';
  const modules=new Map([
    ['/compact.js','app/operator/compactInvoicePacket.js'],
    ['/lib.js','node_modules/pdf-lib/dist/pdf-lib.esm.min.js'],
    ['/pdfjs-dist/build/pdf.mjs','node_modules/pdfjs-dist/build/pdf.mjs'],
    ['/pdfjs-dist/build/pdf.worker.min.mjs','node_modules/pdfjs-dist/build/pdf.worker.min.mjs'],
  ]);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:
      '<script type="importmap">{"imports":{"pdf-lib":"/lib.js","pdfjs-dist/":"/pdfjs-dist/"}}</script>'});
    const path=modules.get(url.pathname);
    return path?route.fulfill({path,contentType:'text/javascript'}):route.abort();
  });
  await page.goto(origin);
  const result=await page.evaluate(async()=>{
    const {PDFDocument,degrees}=await import('pdf-lib');
    const {compactInvoicePacket}=await import('/compact.js');
    const pdf=await PDFDocument.create();
    pdf.setTitle('Fixture invoice');
    pdf.setSubject('Test packet with five delivery receipts');
    pdf.setAuthor('Fixture carrier');
    pdf.addPage([612,792]).drawText('Freight invoice');
    pdf.addPage([608,792]).drawText('Signed rate confirmation');

    // Deterministic paper grain keeps the first, highest-quality pass over
    // the email limit. Distinct page widths expose dropped or reordered PODs.
    const canvas=document.createElement('canvas');
    canvas.width=1440;canvas.height=1920;
    const ctx=canvas.getContext('2d',{alpha:false});
    const paper=ctx.createImageData(canvas.width,canvas.height);
    let seed=17;
    for(let i=1;i<=5;i++){
      for(let p=0;p<paper.data.length;p+=4){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        paper.data[p]=paper.data[p+1]=paper.data[p+2]=255-(seed>>>26);
        paper.data[p+3]=255;
      }
      ctx.putImageData(paper,0,0);
      ctx.font='bold 52px sans-serif';
      ctx.fillText('Proof of delivery '+i,80,125);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.97));
      const photo=await pdf.embedJpg(await blob.arrayBuffer());
      const sheet=pdf.addPage([590+i,792]);
      sheet.drawImage(photo,{width:sheet.getWidth(),height:sheet.getHeight()});
      if(i===3)sheet.setRotation(degrees(90));
    }
    const source=new File([await pdf.save()],'fixture.pdf',{type:'application/pdf'});
    const hash=async()=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await source.arrayBuffer())));
    const before=await hash();
    const first=await compactInvoicePacket(source,{maxBytes:source.size});
    const compact=await compactInvoicePacket(source);
    const output=await PDFDocument.load(await compact.arrayBuffer());
    const describe=doc=>({
      title:doc.getTitle(),subject:doc.getSubject(),author:doc.getAuthor(),
      pages:doc.getPages().map(p=>[p.getMediaBox(),p.getCropBox(),p.getRotation().angle]),
    });
    const {getDocument,OPS}=await import('pdfjs-dist/build/pdf.mjs');
    const task=getDocument({data:await compact.arrayBuffer(),isEvalSupported:false});
    const contents=[];
    try{
      const reader=await task.promise;
      for(let i=1;i<=reader.numPages;i++){
        const sheet=await reader.getPage(i);
        if(i<=2)contents.push((await sheet.getTextContent()).items.map(t=>t.str).join(''));
        else contents.push((await sheet.getOperatorList()).fnArray.includes(OPS.paintImageXObject));
        sheet.cleanup();
      }
    }finally{await task.destroy();}
    const controller=new AbortController();
    controller.abort();
    let cancellation;
    try{await compactInvoicePacket(source,{signal:controller.signal});}catch(e){cancellation=e.name;}
    return {source:source.size,first:first.size,optimized:compact.size,filename:compact.name,type:compact.type,
      original:describe(pdf),copy:describe(output),contents,before,after:await hash(),cancellation};
  });
  const limit=2.75*1024*1024;
  const sizes='original '+result.source+', first pass '+result.first+', optimized '+result.optimized+' bytes';
  assert.ok(result.source>result.first&&result.first>limit,'Fixture must exceed the limit after the first pass: '+sizes);
  assert.ok(result.optimized<=limit,'A smaller photo pass should fit the direct email limit: '+sizes);
  assert.equal(result.filename,'fixture.pdf');
  assert.equal(result.type,'application/pdf');
  assert.equal(result.copy.pages.length,7);
  assert.deepEqual(result.copy,result.original,'Keep metadata, page order, geometry and rotation.');
  assert.deepEqual(result.contents,['Freight invoice','Signed rate confirmation',true,true,true,true,true],
    'Keep native text searchable and an image on each delivery page.');
  assert.equal(result.cancellation,'AbortError');
  assert.deepEqual(result.after,result.before,'The reviewed original must stay byte-for-byte intact.');
  console.log('PASS multi-POD invoice compression, metadata, original and cancellation ('+sizes+').');
}finally{await browser.close();}
