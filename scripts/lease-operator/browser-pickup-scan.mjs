// Exercise the real BOL scanner and PDF writer, using synthetic pages only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH || undefined,headless:true});
async function run(wizard) {
  const files=[],counts=[],photos=[];
  const originals=new Map();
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
      if (name==='rr_lease_download_chunk') {
        const {p_document_id,p_index}=req.postDataJSON();
        assert.equal(p_index,0);
        assert.ok(originals.has(p_document_id));
        await route.fulfill({json:originals.get(p_document_id)});
        return true;
      }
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
        const bytes=Buffer.from(args.p_base64,'base64');
        assert.equal(createHash('sha256').update(bytes).digest('hex'),args.p_sha256);
        if (args.p_mime==='application/pdf') {
          assert.equal(args.p_kind,'bol');
          counts.push((await PDFDocument.load(bytes)).getPageCount());
        } else {
          assert.ok(wizard);
          assert.equal(args.p_mime,'image/jpeg');
          photos.push([args.p_kind,args.p_file_name]);
        }
        const doc={id:args.p_request_id,file_name:args.p_file_name,load_id:args.p_load_id,
          kind:args.p_kind==='bol'?'bol':'supporting',attachment_kind:args.p_kind,mime_type:args.p_mime,
          storage_backend:'database',chunk_count:1,is_ready:true,byte_size:bytes.length,sha256:args.p_sha256};
        originals.set(doc.id,args.p_base64);
        files.push(doc);
        stops[0].bolFiles=files.filter(d=>d.kind==='bol').map(d=>({id:d.id,name:d.file_name,original:true}));
        await route.fulfill({json:doc});
      }
      return true;
    }
  });
  const {page,context}=fixture;
  const tap=(root,name)=>root.getByRole('button',{name,exact:true}).first().click();
  if (!wizard) await tap(page,'Add BOL');
  const pickup=wizard?page.locator('[data-pickup-wizard="2"]'):page.locator('details[open][id^="rr-pickup-bol-"]');
  if (!wizard) {
    const categories=pickup.getByRole('group',{name:'Document type'});
    await categories.locator('[data-photo-icon="cargo"]').waitFor();
    await categories.locator('[data-photo-icon="seal"]').waitFor();
    await pickup.getByRole('button',{name:'Take Photo',exact:true}).waitFor();
    await pickup.getByRole('button',{name:'Import File',exact:true}).waitFor();
  }
  await tap(pickup,'Smart Scan');
  const scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.waitFor({timeout:20000});
  const sources=await page.evaluate(n=>Array.from({length:n},(_,i)=>{
    const c=document.createElement('canvas');
    c.width=650;c.height=830;
    const ctx=c.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,650,830);
    ctx.fillStyle='black';ctx.font='25px sans-serif';
    ctx.fillText('Sample lading page '+(i+1),65,60);
    for(let y=120;y<770;y+=50)ctx.fillRect(52,y,540,2);
    return c.toDataURL('image/jpeg',.9).split(',')[1];
  }),wizard?80:9);
  const photo=(encoded,i)=>({name:'photo-'+i+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(encoded,'base64')});
  async function add(pages) {
    await tap(scanner,'Import');
    await scanner.getByLabel('BOL page photos').setInputFiles(pages.map((encoded,i)=>({
      name:'page'+i+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(encoded,'base64'),
    })));
    await scanner.getByText('Page 1 of '+pages.length,{exact:true}).waitFor({timeout:60000});
  }
  await add(sources.slice(0,8));
  await tap(scanner,'Save & scan more');
  await add(sources.slice(8,9));
  await tap(scanner,'Save BOL');
  await scanner.waitFor({state:'hidden'});
  await page.locator('[data-pickup-saved="bol"]').nth(1).waitFor();
  assert.deepEqual(counts,[8,1]);
  assert.equal(new Set(files.map(d=>d.id)).size,2);
  await pickup.getByText(/9 pages saved · 2 PDFs\b/).waitFor({timeout:30000});
  const first=pickup.locator('[data-pickup-saved="bol"]').first();
  await first.scrollIntoViewIfNeeded();
  await first.locator('[data-pickup-page="8"] img[data-pickup-thumb="ready"]').waitFor({timeout:30000});
  if (wizard) {
    const panel=page.locator('[data-pickup-wizard]');
    await tap(panel,'Smart Scan');
    await tap(scanner,'Import');
    const batch=sources.slice(9,26).map(photo);
    batch.splice(10,0,{name:'broken.jpg',mimeType:'image/jpeg',buffer:Buffer.from('oops')});
    await scanner.getByLabel('BOL page photos').setInputFiles(batch);
    const waitText=text=>scanner.getByText(text,{exact:true}).waitFor({timeout:60000});
    await waitText('10 more pages waiting for review.');
    await tap(scanner,'Save & review next');
    await waitText('broken.jpg · 10 waiting');
    await tap(scanner,'Skip this photo');
    await waitText('1 more page waiting for review.');
    await tap(scanner,'Save & review next');
    await waitText('Page 1 of 1');
    await tap(scanner,'Save BOL');
    await scanner.waitFor({state:'hidden'});
    assert.deepEqual(counts,[8,1,8,8,1],'All 17 valid selected photos survive the in-scanner queue.');
    await panel.getByText(/26 pages saved · 5 PDFs\b/).waitFor({timeout:30000});
    const select=(kind,images)=>panel.getByLabel('Choose pickup '+kind+' file',{exact:true}).setInputFiles(images);
    const saved=kind=>panel.locator('[data-pickup-saved="'+kind+'"]');
    const many=sources.slice(26,61).map(photo);
    await select('BOL',many);
    await saved('bol').nth(39).waitFor({timeout:60000});
    await panel.getByText(/61 pages saved · 5 PDFs \+ 35 photos/).waitFor({timeout:30000});
    assert.deepEqual(photos,many.map(file=>['bol',file.name]));
    await tap(panel,'Continue to photos');
    await select('Cargo',sources.slice(61,72).map(photo));
    await select('Seal',sources.slice(72).map(photo));
    await saved('seal').nth(7).waitFor({timeout:60000});
    assert.equal(await saved('cargo').count(),11);
    assert.equal(new Set(files.map(d=>d.id)).size,59);
    await page.reload();
    await saved('seal').nth(7).waitFor();
    assert.equal(await saved('cargo').count(),11);
    await tap(panel,'Back');
    await saved('bol').nth(39).waitFor();
    await panel.getByText(/61 pages saved · 5 PDFs \+ 35 photos/).waitFor({timeout:30000});
    assert.equal(await saved('bol').count(),40);
    assert.equal(files.length,59,'Reload preserves all pickup originals without a repeat upload.');
    console.log('Wizard passed 17-page scanner import with one bad extra image, 35 BOL photos, 11 cargo and 8 seals across reload.');
  }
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
