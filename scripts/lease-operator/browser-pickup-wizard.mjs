// Local iPhone-width pickup email journeys. visit() denies all unhandled remote calls.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[]});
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

// These packet fixtures model metadata, including large originals at exact
// email boundaries. Missing thumbnail bytes must not block file selection.
async function unavailableThumbnail(req,route,docs) {
  const {p_document_id,p_index}=req.postDataJSON();
  assert.ok(docs.some(doc=>doc.id===p_document_id));
  assert.equal(p_index,0);
  await route.fulfill({json:''});
  return true;
}

function pickupPanel(page,stops) {
  const pickup=page.locator('li[data-progress] > details').filter({has:page.locator('summary').filter({hasText:stops[0].place})}).first();
  const panel=pickup.locator('[data-pickup-wizard]');
  const showPickup=async()=>{
    await pickup.locator('summary').first().waitFor();
    if (!await pickup.evaluate(el=>el.open)) await pickup.locator('summary').first().tap();
    await panel.waitFor();
  };
  return {pickup,panel,showPickup};
}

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
      if (req.method()==='POST' && name==='rr_lease_download_chunk') return unavailableThumbnail(req,route,files);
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
  const {pickup,panel,showPickup}=pickupPanel(page,stops);
  const send=button(panel,office?'Send reviewed files':'Finish & send to broker');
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
      await panel.getByText(/submitted from Outlook/i).first().waitFor();
      assert.equal(await send.count(),0);
      await button(panel,'Review pickup files & email').tap();
      await step(2);
      await panel.locator('[data-pickup-saved="bol"]').nth(3).waitFor();
      assert.equal(await panel.locator('[data-pickup-saved]').count(),6);
      assert.equal(await send.count(),0);
      assert.deepEqual(submitted,[]);
    } else {
      await step(2);
      await panel.locator('[data-pickup-saved="bol"]').nth(3).waitFor();
      await panel.locator('[data-pickup-saved="cargo"]').waitFor();
      await panel.locator('[data-pickup-saved="seal"]').waitFor();
      await button(panel,'Review pickup').tap();
      await step(3);
      await button(panel,'Continue to finish').tap();
      await step(4);
      assert.deepEqual(submitted,[],'Review must never send an email.');
      await button(panel,'Back').tap();
      await step(3);
      await button(panel,'Back').tap();
      await step(2);
      await button(panel,'Remove BOL 2').tap();
      await button(panel,'Undo').waitFor();
      assert.equal(await panel.locator('[data-pickup-saved="bol"]').count(),3);
      await button(panel,'Review pickup').tap();
      await step(3);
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
      await button(panel,'Continue to finish').tap();
      await step(4);
      await send.waitFor();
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
        assert.equal(await panel.getByRole('button',{name:'Finish & send to broker',disabled:false}).count(),0);
      } else if (office) {
        await panel.getByText(/Email submitted to broker/i).first().waitFor();
        await panel.getByText(/Office copied/).waitFor();
        assert.equal(stops[0].doneAt,null,'Office paperwork does not confirm driver movement.');
      } else {
        await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
      }
      const transit=page.locator('summary').filter({hasText:'FIX-100'}).getByText('In Transit',{exact:true});
      if (office || uncertain) assert.equal(await transit.count(),0);
      else {
        await transit.waitFor();
        await button(page,'Review completed pickup').waitFor();
      }
      if (!office) {
        await page.reload();await showPickup();
        if (!uncertain) await transit.waitFor();
        await panel.getByText(uncertain?/check sent|check with dispatch|check.*outlook|verify.*email|needs review/i:/Email submitted to broker/i).first().waitFor();
      }
      assert.equal(await panel.getByRole('button',{name:'Finish & send to broker',disabled:false}).count(),0);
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

// The Edge function owns the cursor. Every request must identify the whole reviewed
// packet in the same order, including when a fresh browser resumes a partial send.
async function multipart(interrupt) {
  const bol1={...files[0],byte_size:interrupt?1_400_000:95_000};
  const bol2={...files[2],byte_size:interrupt?1_500_000:95_000};
  const seal={...files[4],byte_size:interrupt?1_000_000:95_000};
  function cargo(i) {
    const name='cargo-'+i+'.jpg';
    return {...files[3],id:'00000000-0000-4000-8000-000000000'+(200+i),file_name:name,
      sha256:createHash('sha256').update(name).digest('hex'),byte_size:interrupt?1_100_000:95_000};
  }
  const photos=Array.from({length:interrupt?1:23},(_,i)=>cargo(i));
  const docs=[seal,bol1,files[1],...photos,bol2]; // deliberately mixed filing order
  const documentIds=[bol1,bol2,...photos,seal].map(d=>d.id);
  // The two BOLs exactly fill the byte limit. In the other fixture only the
  // file-count limit is reached, so just the seal goes in the second email.
  const boundary=interrupt?2:25;
  const delivered=[],actions=[];
  let requests=0,partialReads=0,release;
  const holdLast=new Promise(resolve=>{release=resolve;});
  const common={recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:false};
  let status={...common,status:'ready',documentIds:[],sentAt:null,source:null,reason:null,sentParts:0};
  const fixture=await visit(browser,{width:375,height:667},{
    pickupTools:true,
    configureStops(stops) {
      Object.assign(stops[0],{key:stopKey,terminalWorkflow:true,arrivedAt:now(),brokerArrivalNotice:'queued',
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},
        bolFiles:docs.filter(f=>f.kind==='bol').map(f=>({id:f.id,name:f.file_name,attachedAt:f.created_at,original:true}))});
    },
    async intercept({req,url,route,stops}) {
      const name=url.pathname.split('/').at(-1);
      if (req.method()==='POST' && name==='rr_lease_download_chunk') return unavailableThumbnail(req,route,docs);
      if (req.method()!=='POST'||!['rr_driver_terminal_step','rr_pickup_attachments','rr_pickup_mail_status','rr-pickup-packet'].includes(name)) return false;
      const body=req.postDataJSON();
      let data;
      if (name==='rr-pickup-packet') {
        assert.equal(url.pathname,'/functions/v1/rr-pickup-packet');
        assert.deepEqual(body,{loadId,stopKey,...common,documentIds},'The exact initial selection must survive every part, failure and reload.');
        ++requests;
        if (requests===1) {
          delivered.push(...body.documentIds.slice(0,boundary));
          status={...status,status:'retry',source:'app',documentIds:body.documentIds,parts:2,sentParts:1,part:1,count:documentIds.length};
          data={...status,status:'continue'};
        } else if (interrupt && requests===2) {
          await route.abort('connectionreset');
          return true;
        } else {
          assert.equal(requests,interrupt?3:2,'Do not replay an accepted email.');
          assert.equal(status.sentParts,1);
          await holdLast;
          delivered.push(...body.documentIds.slice(boundary));
          status={...status,status:'accepted',part:2,sentParts:2,sentAt:now()};
          data=status;
        }
      } else {
        assert.equal(body.p_load_id,loadId);
        assert.equal(body.p_stop_key,stopKey);
        if (name==='rr_pickup_attachments') data=docs;
        else if (name==='rr_pickup_mail_status') {
          if (status.status==='retry') ++partialReads;
          data=status;
        } else {
          assert.equal(body.p_action,'complete');
          assert.equal(status.status,'accepted');
          assert.deepEqual(delivered,documentIds,'Every selected file must be delivered exactly once before advancing.');
          actions.push(body.p_action);
          stops[0].doneAt=now();
          data=stops[0];
        }
      }
      await route.fulfill({json:data});return true;
    },
  });
  const {page,context,stops}=fixture;
  const {panel,showPickup}=pickupPanel(page,stops);
  const remaining=button(panel,'Send remaining & finish');
  const expectPart=()=>{
    let seen=0;
    return page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith('/rr-pickup-packet') && ++seen===2);
  };
  try {
    await showPickup();
    await button(panel,'Remove BOL 2').tap();
    await button(panel,'Undo').waitFor();
    await button(panel,'Review pickup').tap();
    await button(panel,'Continue to finish').tap();
    await panel.getByText(new RegExp('^'+documentIds.length+' selected')).waitFor();
    assert.equal(requests,0);
    const second=expectPart();
    await button(panel,'Finish & send to broker').tap();
    await second;
    if (interrupt) {
      await remaining.waitFor();
      assert.equal(requests,2);
      assert.deepEqual(actions,[]);
      assert.equal(stops[0].doneAt,null);
      const priorReads=partialReads;
      docs.unshift(cargo(90)); // added by dispatch after part 1, outside this packet
      await page.evaluate(key=>sessionStorage.removeItem(key),'rr:pickup:'+loadId+':'+stopKey+':driver');
      await page.reload();
      await showPickup();
      await remaining.waitFor();
      assert.ok(partialReads>priorReads,'Restore progress from the server, without a local draft.');
      assert.equal(await panel.getAttribute('data-pickup-wizard'),'4');
      assert.equal(requests,2,'Reload must never submit the remaining email automatically.');
      const resumed=page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith('/rr-pickup-packet'));
      await remaining.tap();
      await resumed;
    }
    assert.deepEqual(delivered,documentIds.slice(0,boundary));
    assert.deepEqual(actions,[]);
    assert.equal(stops[0].doneAt,null);
    assert.equal(await button(panel,'Finish pickup').count(),0);
    release();
    await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
    await page.reload();
    await showPickup();
    await panel.getByText(/Email submitted to broker/i).first().waitFor();
    assert.equal(await remaining.count(),0);
    assert.equal(await button(panel,'Finish & send to broker').count(),0);
    assert.equal(requests,interrupt?3:2);
    assert.deepEqual(delivered,documentIds);
    assert.deepEqual(actions,['complete']);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
  } catch (error) {
    console.error({interrupt,requests,partialReads,actions},(await page.locator('body').innerText()).slice(0,3200));
    throw error;
  } finally {release();await context.close();}
}

try {
  await journey();
  await journey({office:true});
  await journey({external:true});
  await journey({uncertain:true});
  console.log('Pickup wizard passed: driver and office, reselection, combined mail, duplicate taps, external receipt, uncertain delivery and reload.');
  await multipart(false);
  await multipart(true);
  console.log('Multipart pickup passed: 26 files in one tap, interrupted 5 MB packet resumed from the server, and no premature completion.');
} finally {await browser.close();}
