// Local iPhone-width pickup email journeys. visit() denies all unhandled remote calls.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const loadId='00000000-0000-4000-8000-000000000003';
const operatorId='00000000-0000-4000-8000-000000000002';
const stopKey='1'.repeat(32)+'-1';
const recipient='assigned@example.test',cc='driver@example.test';
const now=()=>new Date().toISOString();
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const files=['bol','bol','bol','cargo','seal'].map((kind,i)=>{
  const name=['page-1.pdf','wrong.pdf','page-2.pdf','cargo.jpg','seal.jpg'][i];
  return {id:'00000000-0000-4000-8000-00000000010'+i,load_id:loadId,file_name:name,
    attachment_kind:kind,kind:kind==='bol'?'bol':'supporting',mime_type:kind==='bol'?'application/pdf':'image/jpeg',
    created_at:now(),byte_size:1024,sha256:createHash('sha256').update(name).digest('hex'),
    is_ready:true,chunk_count:1,storage_backend:'database'};
});
const selected=files.filter(f=>f.file_name!=='wrong.pdf').map(f=>f.id).sort();
// A repeated original must remain on file but go out only once.
files.push({...files[0],id:'00000000-0000-4000-8000-000000000109',file_name:'duplicate-page-1.pdf'});

async function journey({office=false,external=false,uncertain=false}={}) {
  const submitted=[],actions=[];
  let status={status:'ready',recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:false,sentAt:null,source:null,documentIds:[],reason:null};
  if (external) status={...status,status:'accepted',source:'outlook',sentAt:now(),count:4};
  let release;
  const mailResponse=new Promise(resolve=>{release=resolve;});
  const fixture=await visit(browser,office?{width:390,height:844}:{width:375,height:667},{
    profile:office?'carrier':undefined,pickupTools:true,
    configureStops(stops) {
      Object.assign(stops[0],{key:stopKey,terminalWorkflow:true,arrivedAt:now(),brokerArrivalNotice:'queued',
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},
        doneAt:external?now():null,bolFiles:files.filter(f=>f.kind==='bol').map(f=>({
          id:f.id,name:f.file_name,attachedAt:f.created_at,original:true,
        }))});
    },
    async intercept({req,url,route,stops}) {
      const name=url.pathname.split('/').at(-1);
      if (req.method()!=='POST'||!['rr_driver_terminal_step','rr_pickup_attachments','rr_pickup_mail_status','rr-pickup-packet'].includes(name)) return false;
      const body=req.postDataJSON();
      const actor=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url')).sub;
      assert.equal(actor,office?'00000000-0000-4000-8000-000000000011':'00000000-0000-4000-8000-000000000001');
      if (name!=='rr-pickup-packet') {
        assert.equal(body.p_load_id,loadId);
        assert.equal(body.p_stop_key,stopKey);
      }
      let data;
      if (name==='rr_driver_terminal_step') {
        assert.ok(!office&&!external&&!uncertain);
        assert.equal(body.p_action,'complete');
        assert.equal(status.status,'accepted');
        actions.push(body.p_action);
        stops[0].doneAt=now();
        data=stops[0];
      } else if (name==='rr_pickup_attachments') data=files;
      else if (name==='rr_pickup_mail_status') data=status;
      else {
        assert.equal(url.pathname,'/functions/v1/rr-pickup-packet');
        assert.deepEqual({...body,documentIds:[...body.documentIds].sort()},{loadId,stopKey,documentIds:selected,recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:false});
        submitted.push(body);
        assert.equal(submitted.length,1,'One packet per pickup even with rapid taps.');
        await mailResponse;
        status={...status,status:uncertain?'review':'accepted',source:'app',sentAt:uncertain?null:now(),
          documentIds:body.documentIds,count:body.documentIds.length,reason:uncertain?'Check Sent Items with dispatch.':null};
        data=status;
      }
      await route.fulfill({json:data});return true;
    },
  });
  const {page,context,stops}=fixture;
  const pickup=page.locator('li[data-progress] > details').filter({has:page.locator('summary').filter({hasText:stops[0].place})}).first();
  const panel=pickup.locator('[data-pickup-wizard]');
  const send=button(panel,'Send to broker');
  const showPickup=async()=>{
    await pickup.locator('summary').first().waitFor();
    if (!await pickup.evaluate(el=>el.open)) await pickup.locator('summary').first().tap();
    await panel.waitFor();
  };
  async function step(n) {
    await pickup.locator('[data-pickup-wizard="'+n+'"]').waitFor();
    assert.equal(await panel.count(),1);
    const nav=panel.getByRole('navigation',{name:'Pickup steps'});
    assert.equal(await nav.getByRole('button').count(),4);
    assert.equal(await nav.getByRole('button').nth(n-1).getAttribute('aria-current'),'step');
    assert.equal(await pickup.getByRole('button',{name:/^Email broker$|^Email shipper$|^Email BOL to broker$|^Add POD$/i}).count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    if (process.env.QA_SCREEN_DIR && !office && !external && !uncertain) {
      await panel.screenshot({path:process.env.QA_SCREEN_DIR+'/pickup-wizard-'+n+'.png'});
    }
  }
  try {
    if (office) {
      await page.locator('summary').filter({hasText:/^Profile$/}).tap();
      await page.getByLabel('Workspace').selectOption(operatorId);
    }
    await showPickup();
    if (external) {
      await panel.getByText(/Sent from Outlook/i).first().waitFor();
      assert.equal(await send.count(),0);
      await button(panel,'View pickup files').tap();
      await step(2);
      await panel.locator('[data-pickup-saved="bol"]').nth(3).waitFor();
      assert.equal(await send.count(),0);
      assert.deepEqual(submitted,[]);
    } else {
      await step(2);
      await panel.locator('[data-pickup-saved="bol"]').nth(3).waitFor();
      await button(panel,'Continue to photos').tap();
      await step(3);
      await panel.locator('[data-pickup-saved="cargo"]').waitFor();
      await panel.locator('[data-pickup-saved="seal"]').waitFor();
      await button(panel,'Review & send').tap();
      await step(4);
      assert.deepEqual(submitted,[],'Review must never send an email.');
      await button(panel,'Back').tap();
      await step(3);
      await button(panel,'Back').tap();
      await step(2);
      await button(panel,'Exclude wrong.pdf').tap();
      await button(panel,'Include wrong.pdf').waitFor();
      await button(panel,'Continue to photos').tap();
      await button(panel,'Review & send').tap();
      await step(4);
      await send.waitFor();
      const preview=await panel.innerText();
      assert.ok(preview.includes(recipient)&&preview.includes(cc),'Broker and assigned driver are visible at review.');
      assert.match(preview,/Office copy included/);
      assert.match(preview,/4 selected/);
      assert.match(preview,/Identical copies are sent once/);
      const skipped=panel.getByRole('checkbox',{name:'Include wrong.pdf'});
      assert.equal(await skipped.isChecked(),false);
      await skipped.check();
      await panel.getByText(/5 selected/).waitFor();
      await skipped.uncheck();
      await panel.getByText(/4 selected/).waitFor();
      await panel.locator('summary').filter({hasText:'Preview email'}).tap();
      await panel.getByText(/The truck is loaded for load #FIX-100/).waitFor();
      assert.match(preview,/Narta/i);
      assert.match(preview,/\bCC\b/i);
      assert.equal(await panel.getByRole('textbox').count(),0,'No ad-hoc addresses may be substituted.');
      assert.equal(await send.isEnabled(),true);
      assert.equal(await send.evaluate(b=>b.getBoundingClientRect().height>=44),true);
      const sending=page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/rr-pickup-packet'));
      const originalButton=await send.elementHandle();
      await send.tap();
      await originalButton.evaluate(b=>b.click());
      await sending;
      assert.deepEqual(actions,[]);
      assert.equal(stops[0].doneAt,null);
      release();
      if (uncertain) {
        await panel.getByText(/check sent|check with dispatch|check.*outlook|verify.*email|needs review/i).first().waitFor();
        assert.equal(stops[0].doneAt,null);
        assert.equal(await panel.getByRole('button',{name:'Send to broker',disabled:false}).count(),0);
      } else if (office) {
        await panel.getByText(/Sent to broker/i).first().waitFor();
        await panel.getByText(/Office copied/).waitFor();
        assert.equal(stops[0].doneAt,null,'Office paperwork does not confirm driver movement.');
      } else {
        await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
      }
      if (!office) {
        await page.reload();await showPickup();
        await panel.getByText(uncertain?/check sent|check with dispatch|check.*outlook|verify.*email|needs review/i:/Sent to broker/i).first().waitFor();
      }
      assert.equal(await panel.getByRole('button',{name:'Send to broker',disabled:false}).count(),0);
      assert.equal(submitted.length,1);
    }
    assert.deepEqual(actions,office||external||uncertain?[]:['complete']);
    assert.equal(fixture.arrivals(),0);
    assert.deepEqual(fixture.completions,[]);
    assert.deepEqual(fixture.attachmentRequests,[]);
    assert.deepEqual(fixture.reviewRequests,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
  } catch (error) {
    console.error({office,external,uncertain},(await page.locator('body').innerText()).slice(0,3200));
    throw error;
  } finally {release();await context.close();}
}
try {
  await journey();
  await journey({office:true});
  await journey({external:true});
  await journey({uncertain:true});
  console.log('Pickup wizard passed: driver and office, reselection, combined mail, duplicate taps, external receipt, uncertain delivery and reload.');
} finally {await browser.close();}
