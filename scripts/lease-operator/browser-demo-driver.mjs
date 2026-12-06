// Run on localhost only. visit() provides a synthetic signed-in workspace,
// blocks external traffic and treats unexpected service calls as failures.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {verifyPhotoControls} from './browser-pickup-photo-controls.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const example=await PDFDocument.create();
example.addPage().drawText('Simulation only');
const file={name:'practice-only.pdf',mimeType:'application/pdf',buffer:Buffer.from(await example.save())};

example.addPage().drawText('Practice POD / Second page',{x:80,y:400,size:30});
const twoPages={...file,buffer:Buffer.from(await example.save())};

async function journey(owner) {
  const viewport=owner ? {width:390,height:844} : {width:375,height:667};
  const blocked=[];
  let inDemo=false;
  const fixture=await visit(browser,viewport,{
    profile:owner?'carrier':undefined,
    async intercept({req,url,route}) {
      // Never allow demo data, even on a screen with a live assignment. The
      // covered page may still poll its notices or refresh its existing session.
      const api=url.pathname.startsWith('/api/') || url.hostname.endsWith('.supabase.co');
      if (!api || req.method()==='OPTIONS') return false;
      const endpoint=url.pathname.split('/').pop();
      const demo=/demo-load-001|practice-only\.pdf|demo-pod\.pdf/i.test(url.href+' '+(req.postData()||''));
      const background=['rr_company_my_offices','rr_driver_notices','rr_driver_detention_stops'];
      if (!demo && (!inDemo || req.method()==='GET'||background.includes(endpoint))) return false;
      blocked.push(req.method()+' '+url.pathname);
      await route.abort();
      return true;
    },
  });
  const {page,context,stops}=fixture;
  const initialStops=structuredClone(stops);
  const dialog=page.locator('[data-demo-driver]');
  const live=page.getByText(owner?'No assigned loads.':'Fixture Cold Storage',{exact:true}).first();
  const profile=page.locator('summary[aria-label="Profile"]');
  const tap=async name=>button(dialog,name).tap();
  const saved=kind=>dialog.locator('[data-pickup-saved="'+kind+'"]');
  async function verifyThumbnail(row,pages=1){
    await row.scrollIntoViewIfNeeded();
    const images=row.locator('img[data-pickup-thumb="ready"]');
    await images.nth(pages-1).waitFor({timeout:30000});
    assert.equal(await images.count(),pages);
    const sources=await images.evaluateAll(list=>Promise.all(list.map(async img=>{
      await img.decode();
      return img.src;
    })));
    assert.equal(new Set(sources).size,pages,'Every distinct sample page needs its own preview.');
  }
  let pickupColors;
  async function documentControls(panel){
    const controls=['Smart Scan','Take Photo','Import File'];
    const actions=await Promise.all(controls.map(async name=>{
      const action=button(panel,name);
      await action.locator('svg').waitFor();
      const box=await action.boundingBox();
      assert.ok(box.height>=44 && box.width>=44,name+' has a touch-sized target.');
      return {box,color:await action.evaluate(el=>getComputedStyle(el).backgroundColor)};
    }));
    const [scan,camera,importFile]=actions.map(a=>a.box);
    assert.ok(scan.y+scan.height<=camera.y && camera.y+camera.height<=importFile.y,'Stack scanner, camera and import in order.');
    const colors=actions.map(a=>a.color);
    assert.equal(new Set(colors).size,3,'Each source has a distinct color.');
    if(pickupColors) assert.deepEqual(colors,pickupColors,'Delivery uses the same action colors as pickup.');
    else pickupColors=colors;
    assert.doesNotMatch(await panel.innerText(),/Each file saves automatically|Large photos optimized|Photos or files|Scan POD/i);
  }
  let sequence=0;
  async function layout() {
    assert.equal(await dialog.evaluate(node=>node.scrollWidth>node.clientWidth+1),false,'No sideways scrolling on a phone');
    assert.equal(await dialog.locator('a[href^="tel:"],a[href^="mailto:"],a[href^="https:"]').count(),0);
    assert.doesNotMatch(await dialog.innerText(),/FIX-100|Fixture Cold Storage|assigned@example\.test|hotmail\.com/i);
    if(process.env.QA_SCREEN_DIR) await page.screenshot({
      path:process.env.QA_SCREEN_DIR+'/demo-'+(owner?'owner':'driver')+'-'+(++sequence)+'.png',
    });
  }
  async function enter(){
    await profile.tap();
    const launch=button(page,'Training Demo');
    await launch.waitFor();
    inDemo=true;
    await launch.tap();
    await page.getByRole('dialog',{name:'Training Demo',exact:true}).waitFor();
    assert.equal(await button(dialog,'Test Narta email').count(),0);
    await dialog.getByText('Practice only · No live emails',{exact:true}).waitFor();
    await button(dialog,'Start demo load').waitFor();
    await button(dialog,'Start at delivery').waitFor();
    await layout();
  }
  async function leave(){
    await tap('Exit demo');
    await dialog.waitFor({state:'hidden'});
    inDemo=false;
    await live.waitFor();
    assert.equal(await page.getByRole('button',{name:'LOAD',exact:true}).getAttribute('aria-pressed'),'true');
    assert.deepEqual(stops,initialStops);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs || []),[]);
    assert.deepEqual(await page.evaluate(()=>window.demoEffects),[]);
    assert.equal(await page.evaluate(()=>[sessionStorage,localStorage].some(s=>
      Object.entries(s).some(([key,value])=>/demo-load-001|practice-only\.pdf|demo-pod\.pdf/i.test(key+' '+value)))),false);
    assert.equal(fixture.arrivals(),0);
    assert.deepEqual(fixture.completions,[]);
    assert.deepEqual(fixture.bolRequests,[]);
    assert.deepEqual(fixture.podMailRequests,[]);
    assert.deepEqual(fixture.attachmentRequests,[]);
    assert.deepEqual(fixture.reviewRequests,[]);
    assert.equal(context.pages().length,1);
    fixture.check();
  }
  async function scan(kind){
    const data=await page.evaluate(label=>{
      const c=document.createElement('canvas');
      c.width=650;c.height=830;
      const ctx=c.getContext('2d');
      ctx.fillStyle='white';ctx.fillRect(0,0,650,830);
      ctx.fillStyle='black';ctx.font='25px sans-serif';
      ctx.fillText('Practice '+label+'   DEMO-001',65,60);
      for(let y=120;y<770;y+=50)ctx.fillRect(52,y,540,2);
      return c.toDataURL('image/jpeg',.9).split(',')[1];
    },kind);
    await tap('Smart Scan');
    const scanner=page.getByRole('dialog',{name:kind+' scanner'});
    await button(scanner,'Import').tap();
    await scanner.getByLabel(kind+' page photos').setInputFiles({
      name:'test-'+kind+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(data,'base64'),
    });
    await scanner.getByText('Page 1 of 1',{exact:true}).waitFor({timeout:60000});
    await button(scanner,kind==='BOL'?'Save BOL':'Upload POD').tap();
    await scanner.waitFor({state:'hidden'});
  }
  async function delivery(){
    await tap('Arrive at receiver');
    await tap('Confirm check-in');
    await tap('Unloading done');
    await button(dialog,'Use sample POD').waitFor();
    const pod=dialog.locator('[data-demo-delivery="3"]');
    const rows=dialog.locator('[data-delivery-saved="pod"]');
    await documentControls(pod);
    assert.ok(await button(pod,'Review delivery').isDisabled());
    await layout();
    if(owner) {
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),tap('Import File')]);
      assert.ok(picker.isMultiple());
      assert.equal(await picker.element().getAttribute('capture'),null);
      assert.equal(await picker.element().getAttribute('aria-label'),'Choose POD files');
      await picker.setFiles(twoPages);
    } else {
      const [camera]=await Promise.all([page.waitForEvent('filechooser'),tap('Take Photo')]);
      assert.equal(await camera.element().getAttribute('capture'),'environment');
      assert.equal(await camera.element().getAttribute('aria-label'),'Take POD photo');
      await camera.setFiles([]);
      await tap('Use sample POD');
    }
    const filename=owner?twoPages.name:'Demo-POD.pdf';
    const pages=owner?2:1;
    const initialCount=owner?/2 pages saved · 1 PDF\b/:/1 page saved · 1 PDF\b/;
    await verifyThumbnail(rows.first(),pages);
    await pod.getByText(initialCount).waitFor();
    assert.equal(await rows.count(),1);
    if(process.env.QA_SCREEN_DIR) await pod.screenshot({
      path:process.env.QA_SCREEN_DIR+(owner?'/demo-delivery-two-pages.png':'/demo-delivery-sample.png'),
    });
    await tap('Preview POD 1');
    const pdf=page.getByRole('dialog',{name:filename,exact:true});
    await pdf.getByRole('img',{name:'Page '+pages+' of '+pages}).waitFor({timeout:30000});
    await button(pdf,'Close').tap();
    await button(pod,'Remove POD 1').locator('svg').waitFor();
    await tap('Remove POD 1');
    await button(pod,'Undo').waitFor();
    assert.equal(await rows.count(),0,'Removing the PDF deselects the entire document.');
    assert.ok(await button(pod,'Review delivery').isDisabled());
    await tap('Undo');
    await verifyThumbnail(rows.first(),pages);
    await pod.getByText(initialCount).waitFor();
    if(owner){
      await scan('POD');
      await verifyThumbnail(rows.nth(1));
      await pod.getByText(/3 pages saved · 2 PDFs\b/).waitFor();
    }
    await tap('Review delivery');
    await button(dialog,'Simulate send').waitFor();
    const review=dialog.locator('[data-demo-delivery="4"]');
    await verifyThumbnail(rows.first(),pages);
    await review.getByText(owner?/3 pages saved · 2 PDFs\b/:initialCount).waitFor();
    assert.equal(await button(review,'Remove POD 1').count(),0);
    await tap('Back');
    await pod.waitFor();
    await verifyThumbnail(rows.first(),pages);
    assert.equal(await rows.count(),owner?2:1,'Back retains POD selection.');
    await tap('Review delivery');
    await button(dialog,'Simulate send').waitFor();
    await layout();
    await tap('Simulate send');
    await dialog.getByRole('heading',{name:'Demo complete',exact:true}).waitFor();
    assert.equal(await dialog.locator('li[data-past]').count(),owner?1:2);
    await layout();
  }
  try {
    await page.evaluate(()=>{
      window.demoEffects=[];
      window.open=()=>{window.demoEffects.push('open');return null;};
      Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{window.demoEffects.push('share');}});
      for(const [proto,methods] of [[Storage.prototype,['setItem']],[IDBObjectStore.prototype,['put','add']]]){
        for(const method of methods){
          const original=proto[method];
          proto[method]=function(...args){
            if(/demo-load-001|practice-only\.pdf|demo-pod\.pdf/i.test(JSON.stringify(args))) window.demoEffects.push(method);
            return original.apply(this,args);
          };
        }
      }
    });
    await enter();
    if(owner) await tap('Start at delivery');
    else {
      await tap('Start demo load');
      await tap('Arrive at shipper');
      await tap('Confirm arrival');
      await tap('Loading done');
      await button(dialog,'Use sample BOL').waitFor();
      await documentControls(dialog.locator('[data-pickup-wizard="2"]'));
      await layout();
      await tap('Use sample BOL');
      await verifyThumbnail(saved('bol').first(),2);
      assert.equal(await saved('bol').count(),1,'A two-page scan is one attachment.');
      await dialog.getByText(/2 pages saved · 1 PDF\b/).waitFor();
      if(process.env.QA_SCREEN_DIR) await dialog.locator('[data-pickup-wizard="2"]').screenshot({
        path:process.env.QA_SCREEN_DIR+'/demo-pickup-two-pages.png',
      });
      await tap('Preview BOL 1');
      const sample=page.getByRole('dialog',{name:'Demo-BOL.pdf',exact:true});
      await sample.getByRole('img',{name:'Page 2 of 2'}).waitFor({timeout:30000});
      await button(sample,'Close').tap();
      await tap('Remove BOL 1');
      await button(dialog,'Undo').waitFor();
      await dialog.getByText(/\b0 saved\b/).waitFor();
      assert.equal(await saved('bol').count(),0);
      assert.equal(await button(dialog,'Continue to photos').isDisabled(),true,'A required BOL must remain in the packet.');
      await tap('Undo');
      await verifyThumbnail(saved('bol').first(),2);
      await dialog.getByText(/2 pages saved · 1 PDF\b/).waitFor();
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),tap('Import File')]);
      assert.ok(picker.isMultiple());
      assert.equal(await picker.element().getAttribute('capture'),null);
      await picker.setFiles(file);
      await saved('bol').nth(1).waitFor();
      await tap('Remove BOL 2');
      await button(dialog,'Undo').waitFor();
      await dialog.getByLabel('Choose pickup BOL file',{exact:true}).setInputFiles(file);
      await saved('bol').nth(1).waitFor();
      assert.equal(await button(dialog,'Undo').count(),0,'Re-adding the same original restores it without a duplicate.');
      await verifyThumbnail(saved('bol').nth(1));
      await dialog.getByText(/3 pages saved · 2 PDFs\b/).waitFor();
      if(process.env.QA_SCREEN_DIR) {
        await dialog.locator('[data-pickup-wizard="2"]').evaluate(node=>node.scrollIntoView({block:'start',behavior:'instant'}));
        await page.screenshot({path:process.env.QA_SCREEN_DIR+'/demo-pickup-pair.png'});
      }
      await scan('BOL');
      for(let i=0;i<3;i++) await verifyThumbnail(saved('bol').nth(i),i===0?2:1);
      await dialog.getByText(/4 pages saved · 3 PDFs\b/).waitFor();
      await layout();
      if(process.env.QA_SCREEN_DIR) await dialog.locator('[data-pickup-wizard="2"]').screenshot({
        path:process.env.QA_SCREEN_DIR+'/demo-pickup-bol.png',
      });
      await tap('Remove BOL 3');
      await button(dialog,'Undo').waitFor();
      await dialog.getByText(/3 pages saved · 2 PDFs\b/).waitFor();
      assert.equal(await saved('bol').count(),2);
      await tap('Continue to photos');
      await verifyPhotoControls(dialog);
      await layout();
      if(process.env.QA_SCREEN_DIR) await dialog.locator('[data-pickup-wizard="3"]').screenshot({
        path:process.env.QA_SCREEN_DIR+'/demo-pickup-photos.png',
      });
      await tap('Use sample photos');
      await verifyThumbnail(saved('cargo').first());
      await verifyThumbnail(saved('seal').first());
      await tap('Back');
      await saved('bol').nth(1).waitFor();
      await dialog.getByText(/3 pages saved · 2 PDFs\b/).waitFor();
      assert.equal(await saved('bol').count(),2,'Back preserves the driver’s selection.');
      await tap('Continue to photos');
      await tap('Review & send');
      await button(dialog,'Send to broker').waitFor();
      await layout();
      for (const label of ['demo@example.test','broker@example.test','driver@example.test','No email will be sent.']) {
        assert.ok((await dialog.innerText()).includes(label),'Missing simulated pickup detail '+label);
      }
      await dialog.getByText(/^4 selected/).waitFor();
      assert.equal(await dialog.getByRole('checkbox',{checked:false}).count(),1,'Only the removed scan is skipped.');
      for(const name of ['Demo-BOL.pdf',file.name,'Demo-cargo.jpg','Demo-seal.jpg']){
        assert.ok(await dialog.getByRole('checkbox',{name:'Include '+name,exact:true}).isChecked());
      }
      await tap('Send to broker');
    }
    await delivery();
    await tap('Reset demo');
    await tap('Start demo load');
    await button(dialog,'Arrive at shipper').waitFor();
    assert.equal(await dialog.getByText(/practice-only\.pdf|Demo-POD\.pdf/).count(),0);
    await leave();
    await enter();
    await tap('Start at delivery');
    await button(dialog,'Arrive at receiver').waitFor();
    assert.equal(await dialog.getByText(/practice-only\.pdf|Demo-POD\.pdf/).count(),0);
    await leave();
    console.log('Demo driver passed',owner?'owner delivery shortcut':'driver pickup and delivery',viewport);
  } catch (error) {
    console.error({owner,blocked},(await page.locator('body').innerText()).slice(0,3000));
    throw error;
  } finally {await context.close();}
}
async function practiceWithoutAssignment(){
  const fixture=await visit(browser,{width:320,height:640},{emptyLoads:true});
  const {page,context}=fixture;
  try {
    await page.locator('summary[aria-label="Profile"]').tap();
    await button(page,'Training Demo').tap();
    const dialog=page.getByRole('dialog',{name:'Training Demo',exact:true});
    await button(dialog,'Start demo load').waitFor();
    assert.equal(await button(dialog,'Test Narta email').count(),0);
    await button(dialog,'Start demo load').tap();
    await button(dialog,'Arrive at shipper').waitFor();
    await button(dialog,'Exit demo').tap();
    await dialog.waitFor({state:'hidden'});
    await page.getByText('No assigned loads.',{exact:true}).first().waitFor();
    assert.equal(fixture.arrivals(),0);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
  } finally {await context.close();}
}
try {await journey(false);await journey(true);await practiceWithoutAssignment();} finally {await browser.close();}
