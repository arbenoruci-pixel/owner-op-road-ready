// Run against a local server with synthetic documents only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {PDFDocument}=await import(process.env.PDF_LIB_MODULE?pathToFileURL(process.env.PDF_LIB_MODULE).href:'pdf-lib');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const pdf=await PDFDocument.create();
for(let i=1;i<=24;i++){
  const page=pdf.addPage([612,792]);
  page.drawText('SYNTHETIC RATE CONFIRMATION - PAGE '+i,{x:40,y:740,size:16});
  for(let row=0;row<28;row++)page.drawText('Shipment detail '+row+' - unique page '+i,{x:40,y:690-row*20,size:12});
}
const bytes=Buffer.from(await pdf.save());
const ratecon={doc:{id:'00000000-0000-4000-8000-000000000004',file_name:'fixture-24-pages.pdf',kind:'ratecon',is_current:true,
  revision:1,storage_backend:'database',is_ready:true,chunk_count:1,mime_type:'application/pdf',byte_size:bytes.length,
  sha256:createHash('sha256').update(bytes).digest('hex')},encoded:bytes.toString('base64'),receipt:{accepted_at:null}};
try{
  const fixture=await visit(browser,{width:390,height:844},{ratecon});
  const {page,context}=fixture;
  await page.evaluate(()=>Object.defineProperty(window,'devicePixelRatio',{value:3,configurable:true}));
  await page.getByRole('button',{name:'Rate Con PDF',exact:true}).tap();
  let dialog=page.getByRole('dialog',{name:'Rate confirmation',exact:true});
  await dialog.getByRole('img',{name:'Page 1 of 24',exact:true}).waitFor({timeout:30000});
  await dialog.getByText('Opening PDF…',{exact:true}).waitFor({state:'hidden',timeout:30000});
  const metrics=()=>dialog.locator('canvas').evaluateAll(canvases=>({count:canvases.length,bytes:canvases.reduce((n,c)=>n+c.width*c.height*4,0),
    pages:canvases.map(c=>c.getAttribute('aria-label'))}));
  await page.waitForTimeout(400);
  const initial=await metrics();console.log('24-page PDF opening:',JSON.stringify(initial));
  if(process.env.PDF_WINDOW_BASELINE==='1'){await context.close();}else{
  assert.ok(initial.count<=3,'opening a long PDF retains at most three page bitmaps');
  assert.ok(initial.bytes<37_000_000,'decoded canvases stay bounded independent of packet length');
  assert.equal(await dialog.locator('[data-pdf-page]').count(),24,'every original page remains available to scroll to');
  for(const target of [12,24,1]){
    await dialog.locator('[data-pdf-page="'+target+'"]').scrollIntoViewIfNeeded();
    await dialog.getByRole('img',{name:'Page '+target+' of 24',exact:true}).waitFor({timeout:30000});
    const result=await metrics();
    assert.ok(result.count<=3&&result.bytes<37_000_000,'scrolling releases distant bitmaps before rendering new pages');
    console.log('Viewed original page '+target+':',JSON.stringify(result));
  }
  await dialog.getByRole('button',{name:'Zoom 2×',exact:true}).tap();
  await page.waitForTimeout(700);
  assert.ok((await metrics()).count<=3,'zoom does not retain old-size canvases');
  await dialog.getByRole('button',{name:'Close',exact:true}).tap();await dialog.waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-pdf-page] canvas').count(),0,'closing removes every decoded bitmap');
  await page.getByRole('button',{name:'Rate Con PDF',exact:true}).tap();
  dialog=page.getByRole('dialog',{name:'Rate confirmation',exact:true});
  await dialog.getByRole('img',{name:'Page 1 of 24',exact:true}).waitFor({timeout:30000});
  await dialog.getByRole('button',{name:'Close',exact:true}).tap();
  assert.equal(ratecon.receipt.accepted_at,null,'opening pages never accepts or signs the rate confirmation');
  fixture.check();await context.close();
  console.log('Passed bounded PDF canvas memory, original-page navigation, zoom, close/reopen and manual review controls.');
  }
}finally{await browser.close();}
