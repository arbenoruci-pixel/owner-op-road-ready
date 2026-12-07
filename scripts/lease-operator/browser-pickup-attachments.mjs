// Local-only iPhone-width regression. visit() blocks external traffic, email and real data.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';
import {verifyPhotoControls} from './browser-pickup-photo-controls.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const loadId='00000000-0000-4000-8000-000000000003';
const operatorId='00000000-0000-4000-8000-000000000002';
const pickupKey='1'.repeat(32)+'-1';
const now=()=>new Date().toISOString();
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const saved=[],uploads=[],actions=[];

async function photo(page,name,color) {
  const png=await page.evaluate(color=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=20;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=color;
    ctx.fillRect(0,0,20,20);
    return canvas.toDataURL('image/png').split(',')[1];
  },color);
  return {name,mimeType:'image/png',buffer:Buffer.from(png,'base64')};
}

function bolFiles() {
  return saved.filter(d=>d.kind==='bol').map(d=>({id:d.id,name:d.file_name,attachedAt:d.created_at,original:true}));
}

async function journey({office=false,reopened=false}={}) {
  const finished=office||reopened;
  const loadingUpdates=[];
  let releasePhoto;
  const blocked=new Promise(resolve=>{releasePhoto=resolve;});
  let rejectedPage=null;
  const fixture=await visit(browser,{width:375,height:667},{
    profile:office?'carrier':undefined,broker:false,pickupTools:true,
    configureStops(stops) {
      Object.assign(stops[0],{key:pickupKey,terminalWorkflow:true,arrivedAt:now(),brokerArrivalNotice:'missing',
        terminalRules:{sendDocument:false,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:finished?now():null},
        doneAt:finished?now():null,pickupReopened:reopened,bolFiles:bolFiles()});
    },
    async intercept({req,url,route,stops}) {
      const rpc=url.pathname.split('/').pop();
      if (req.method()==='POST'&&rpc==='rr_lease_download_chunk') {
        const body=req.postDataJSON();
        const index=saved.findIndex(d=>d.id===body.p_document_id);
        assert.ok(index>=0);
        assert.equal(body.p_index,0);
        await route.fulfill({json:uploads[index].p_base64});
        return true;
      }
      if (req.method()!=='POST'||!['rr_driver_terminal_step','rr_pickup_attachments','rr_pickup_attachment_file','rr_pickup_loading','rr_pickup_mail_status'].includes(rpc)) return false;
      const body=req.postDataJSON();
      assert.equal(body.p_load_id,loadId);
      assert.equal(body.p_stop_key,pickupKey);
      const token=req.headers().authorization.split(' ')[1];
      const actor=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub;
      assert.equal(actor,office?'00000000-0000-4000-8000-000000000011':'00000000-0000-4000-8000-000000000001');
      let data;
      if (rpc==='rr_driver_terminal_step') {
        assert.equal(office,false);
        assert.equal(body.p_action,'handled');
        actions.push(body.p_action);
        stops[0].terminalProgress.handledAt=now();
        data=stops[0];
      } else if (rpc==='rr_pickup_mail_status') {
        data={status:'unavailable',recipient:null,cc:'driver@example.test',sentAt:null,source:null,
          loadNumber:'FIX-100',awaitBrokerOk:false,documentIds:[],reason:'Ask dispatch to confirm the broker email.'};
      } else if (rpc==='rr_pickup_loading') {
        assert.equal(reopened,true);
        assert.deepEqual(body,{p_load_id:loadId,p_stop_key:pickupKey,p_open:false});
        loadingUpdates.push(body.p_open);
        stops[0].pickupReopened=body.p_open;
        data=true;
      } else if (rpc==='rr_pickup_attachments') {
        data=saved;
      } else {
        assert.ok(['bol','seal','cargo'].includes(body.p_kind));
        assert.ok(body.p_request_id);
        assert.equal(body.p_mime,'image/png');
        const bytes=Buffer.from(body.p_base64,'base64');
        assert.equal(body.p_sha256,createHash('sha256').update(bytes).digest('hex'));
        if (body.p_file_name==='page-2.png') {
          if (!rejectedPage) {
            rejectedPage=body;
            await route.fulfill({status:503,json:{message:'Fixture missed the upload acknowledgment.'}});
            return true;
          }
          assert.deepEqual(body,rejectedPage,'Retry must preserve the attachment and its original request ID.');
        }
        if (body.p_kind==='cargo') await blocked;
        uploads.push(body);
        data={id:'00000000-0000-4000-8000-'+String(100+uploads.length).padStart(12,'0'),load_id:loadId,
          kind:body.p_kind==='bol'?'bol':'supporting',attachment_kind:body.p_kind,
          file_name:body.p_file_name,is_ready:true,mime_type:body.p_mime,byte_size:bytes.length,
          sha256:body.p_sha256,created_at:now(),storage_backend:'database',chunk_count:1};
        saved.push(data);
        stops[0].bolFiles=bolFiles();
      }
      await route.fulfill({json:data});
      return true;
    },
  });
  const {page,context,stops,check}=fixture;
  try {
    const stop=stops[0];
    const pickup=page.locator('li > details').filter({has:page.locator('summary').filter({hasText:stop.place})}).first();
    const panel=pickup.locator('[data-pickup-wizard]');
    const queued=panel.locator('[data-pickup-queued]');
    const rows=panel.locator('[data-pickup-saved]');
    const camera=panel.getByLabel('Take BOL photo',{exact:true});
    const choose=kind=>panel.getByLabel('Choose pickup '+kind+' file',{exact:true});
    if (reopened) {
      const {arrivedAt,doneAt,terminalProgress}=structuredClone(stop);
      await rows.nth(3).waitFor();
      const firstStop=page.locator('li[data-progress] > details > summary').first();
      assert.ok((await firstStop.innerText()).includes(stop.place),'Reopened pickup is first in the guide.');
      await button(panel,'Continue to photos').tap();
      await panel.locator('[data-pickup-saved="seal"]').waitFor();
      await verifyPhotoControls(panel);
      const [cargoCamera]=await Promise.all([page.waitForEvent('filechooser'),button(panel,'Add cargo photo').tap()]);
      assert.equal(await cargoCamera.element().getAttribute('capture'),'environment');
      await cargoCamera.setFiles(await photo(page,'cargo.png','#552277'));
      await panel.locator('[data-pickup-queued="cargo"]').waitFor();
      assert.equal(await button(panel,'Review & send').isDisabled(),true,'Wait for all uploads before reviewing.');
      releasePhoto();
      await panel.locator('[data-pickup-saved="cargo"]').waitFor();
      assert.equal(uploads.at(-1).p_kind,'cargo');
      assert.equal(stop.bolFiles.length,4);
      assert.deepEqual(loadingUpdates,[],'Adding a photo keeps the pickup open.');
      await button(panel,'Review & send').tap();
      await button(panel,'Finish without email').tap();
      await button(panel,'Finish pickup').tap();
      await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
      assert.equal(stop.pickupReopened,false);
      assert.deepEqual({arrivedAt:stop.arrivedAt,doneAt:stop.doneAt,terminalProgress:stop.terminalProgress},
        {arrivedAt,doneAt,terminalProgress},'Filing additional paperwork preserves all pickup times.');
      assert.ok((await firstStop.innerText()).includes(stops[1].place),'Next delivery returns to the top.');
    } else if (office) {
      await page.locator('summary').filter({hasText:/^Profile$/}).tap();
      await page.getByLabel('Workspace').selectOption(operatorId);
      await pickup.locator('summary').first().waitFor();
      if (!await pickup.evaluate(el=>el.open)) await pickup.locator('summary').first().tap();
      await button(pickup,'View pickup files').tap();
      await rows.nth(1).waitFor();
      assert.equal(await pickup.getByRole('button',{name:'Add POD',disabled:false}).count(),0);
      assert.equal(await page.locator('button:enabled').filter({hasText:'Arrive at receiver'}).count(),0);
      const completedAt=stop.doneAt;
      await choose('BOL').setInputFiles([await photo(page,'page-3.png','#2452ee'),await photo(page,'page-4.png','#03abaa')]);
      await rows.nth(3).waitFor();
      assert.equal(stop.doneAt,completedAt);
      assert.equal(await panel.getByRole('button',{name:/Email BOL|Share BOL/,disabled:false}).count(),0);
      assert.deepEqual(uploads.map(u=>u.p_kind),['bol','bol','seal','bol','bol']);
    } else {
      await pickup.locator('[data-pickup-wizard="1"]').waitFor();
      await panel.getByText('Loading in progress',{exact:true}).waitFor();
      assert.equal(await pickup.getByRole('button',{name:/^Add BOL$|^Email broker$|^Add POD$/}).count(),0);
      if (process.env.QA_SCREEN_DIR) await panel.screenshot({path:process.env.QA_SCREEN_DIR+'/pickup-wizard-1.png'});
      await button(pickup,'Loading done').tap();
      // Start the camera on the driver's confirmation, even without a broker.
      // Cancelling or returning from step 1 must not relaunch it or send mail.
      const scanner=page.getByRole('dialog',{name:'BOL scanner'});
      await scanner.waitFor();
      await page.keyboard.press('Escape');
      await scanner.waitFor({state:'hidden'});
      await button(panel,'Smart Scan').waitFor();
      await button(panel,'Back').tap();
      await button(panel,'Continue to BOL').tap();
      await button(panel,'Smart Scan').waitFor();
      assert.equal(await scanner.count(),0);
      assert.deepEqual(actions,['handled'],'Returning to step 1 must not retime loading.');
      assert.equal(await choose('BOL').evaluate(el=>el.multiple),true);
      const first=await photo(page,'page-1.png','#f5e663');
      assert.equal(await camera.getAttribute('capture'),'environment');
      const [capture]=await Promise.all([page.waitForEvent('filechooser'),button(panel,'Take Photo').tap()]);
      assert.equal(await capture.element().getAttribute('capture'),'environment');
      await capture.setFiles(first);
      await rows.first().waitFor();
      assert.equal(await page.getByRole('dialog').count(),0,'Saving a photo must leave the uploader available.');
      assert.equal(uploads[0].p_base64,first.buffer.toString('base64'));
      await rows.first().scrollIntoViewIfNeeded();
      await rows.first().locator('[data-pickup-thumb="ready"]').waitFor();
      await button(panel,'Preview BOL 1').tap();
      const preview=page.getByRole('dialog',{name:'page-1.png'});
      await preview.getByRole('img',{name:'page-1.png'}).waitFor();
      await button(preview,'Close').tap();
      await camera.setInputFiles(await photo(page,'page-2.png','#17aa66'));
      await button(panel,'Retry page-2.png').waitFor();
      assert.equal(await button(panel,'Continue to photos').isDisabled(),true);
      assert.equal(uploads.length,1);
      await button(panel,'Retry page-2.png').tap();
      await rows.nth(1).waitFor();
      await panel.getByText(/2 photos saved/).waitFor();
      await button(panel,'Continue to photos').tap();
      await button(panel,'Add seal photo').waitFor();
      await verifyPhotoControls(panel);
      const [sealPicker]=await Promise.all([page.waitForEvent('filechooser'),button(panel,'Choose seal photos').tap()]);
      assert.ok(sealPicker.isMultiple());
      assert.equal(await sealPicker.element().getAttribute('capture'),null);
      await sealPicker.setFiles(await photo(page,'seal.png','#b13344'));
      await panel.locator('[data-pickup-saved="seal"]').waitFor();
      await panel.getByText(/1 photo saved/).waitFor();
      await queued.first().waitFor({state:'detached'});
      assert.deepEqual(uploads.map(u=>[u.p_file_name,u.p_kind]),[['page-1.png','bol'],['page-2.png','bol'],['seal.png','seal']]);
      assert.equal(stop.doneAt,null,'Adding documents cannot silently complete the pickup.');
      await page.reload();
      await panel.waitFor();
      if (await panel.getAttribute('data-pickup-wizard')==='3') await button(panel,'Back').tap();
      await rows.nth(1).waitFor();
      assert.equal(await rows.count(),2);
      await rows.nth(1).scrollIntoViewIfNeeded();
      await rows.nth(1).locator('[data-pickup-thumb="ready"]').waitFor();
      await button(panel,'Continue to photos').tap();
      await panel.locator('[data-pickup-saved="seal"]').waitFor();
      assert.deepEqual(stop.bolFiles.map(b=>b.name),['page-1.png','page-2.png']);
    }
    assert.equal(new Set(uploads.map(u=>u.p_request_id)).size,uploads.length);
    assert.deepEqual(actions,['handled']);
    assert.deepEqual(loadingUpdates,reopened?[false]:[]);
    assert.equal(fixture.arrivals(),0);
    assert.deepEqual(fixture.completions,[]);
    assert.deepEqual(fixture.attachmentRequests,[]);
    assert.deepEqual(fixture.reviewRequests,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
    check();
  } catch(error) {
    console.error((await page.locator('body').innerText()).slice(0,3600));
    throw error;
  } finally {releasePhoto();await context.close();}
}

try {
  await journey();
  await journey({office:true});
  await journey({reopened:true});
  console.log('Pickup attachments passed: automatic opening, continued photos, seal, reload, office upload, reopen and finish with trip times intact.');
} finally {await browser.close();}
