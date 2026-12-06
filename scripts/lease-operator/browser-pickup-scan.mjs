// Exercise the real BOL scanner and PDF writer, using synthetic pages only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH || undefined,headless:true});
async function run(wizard) {
  const files=[],counts=[];
  const fixture=await visit(browser,{width:375,height:667},{
    pickupTools:true,broker:false,
    configureStops(stops) {
      if (!wizard) return;
      const at=new Date().toISOString();
      Object.assign(stops[0],{key:'1'.repeat(32)+'-1',arrivedAt:at,terminalWorkflow:true,
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:at,handledAt:at},bolFiles:[]});
    },
    async intercept({url,req,route,stops}) {
      const name=url.pathname.split('/').at(-1);
      if (req.method()!=='POST') return false;
      if (wizard && name==='rr_pickup_mail_status') {
        await route.fulfill({json:{status:'unavailable',reason:'Missing broker email.',cc:'driver@example.test',
          recipient:null,loadNumber:'FIX-100',awaitBrokerOk:false,documentIds:[]}});
        return true;
      }
      if(!['rr_pickup_attachments','rr_pickup_attachment_file'].includes(name))return false;
      const args=req.postDataJSON();
      assert.equal(args.p_stop_key,stops[0].key);
      if(name==='rr_pickup_attachments')await route.fulfill({json:files});
      else {
        assert.equal(args.p_kind,'bol');
        assert.equal(args.p_mime,'application/pdf');
        const bytes=Buffer.from(args.p_base64,'base64');
        assert.equal(createHash('sha256').update(bytes).digest('hex'),args.p_sha256);
        counts.push((await PDFDocument.load(bytes)).getPageCount());
        const doc={id:args.p_request_id,file_name:args.p_file_name,load_id:args.p_load_id,
          kind:'bol',attachment_kind:'bol',mime_type:'application/pdf',is_ready:true,sha256:args.p_sha256};
        files.push(doc);
        stops[0].bolFiles=files.map(d=>({id:d.id,name:d.file_name,original:true}));
        await route.fulfill({json:doc});
      }
      return true;
    }
  });
  const {page,context}=fixture;
  const tap=(root,name)=>root.getByRole('button',{name,exact:true}).first().click();
  if (!wizard) await tap(page,'Add BOL');
  await tap(wizard?page.locator('[data-pickup-wizard="2"]'):page,'Scan BOL');
  const scanner=page.getByRole('dialog',{name:'BOL scanner'});
  const sources=await page.evaluate(()=>Array.from({length:9},(_,i)=>{
    const c=document.createElement('canvas');
    c.width=650;c.height=830;
    const ctx=c.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,650,830);
    ctx.fillStyle='black';ctx.font='25px sans-serif';
    ctx.fillText('Sample lading page '+(i+1),65,60);
    for(let y=120;y<770;y+=50)ctx.fillRect(52,y,540,2);
    return c.toDataURL('image/jpeg',.9).split(',')[1];
  }));
  async function add(pages) {
    await tap(scanner,'Import');
    await scanner.getByLabel('BOL page photos').setInputFiles(pages.map((encoded,i)=>({
      name:'page'+i+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(encoded,'base64'),
    })));
    await scanner.getByText('Page 1 of '+pages.length,{exact:true}).waitFor({timeout:60000});
  }
  await add(sources.slice(0,8));
  await tap(scanner,'Save & scan more');
  await add(sources.slice(8));
  await tap(scanner,'Save BOL');
  await scanner.waitFor({state:'hidden'});
  await page.locator('[data-pickup-saved="bol"]').nth(1).waitFor();
  assert.deepEqual(counts,[8,1]);
  assert.equal(new Set(files.map(d=>d.id)).size,2);
  assert.equal(fixture.arrivals(),0);
  assert.deepEqual(fixture.completions,[]);
  assert.deepEqual(fixture.attachmentRequests,[]);
  fixture.check();
  await context.close();
  console.log(wizard?'Pickup wizard':'Standalone BOL','passed: continuous scanning across 8 + 1 pages, two stored PDFs, no email or trip changes.');
}
try {
  await run(true);
  await run(false);
} finally {await browser.close();}
