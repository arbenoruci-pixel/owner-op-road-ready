// Local synthetic iPhone-width journey; browser API, uploads, and mail delivery are intercepted.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {PDFDocument} from 'pdf-lib';
import {visit,podUploadBytes} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const loadId='00000000-0000-4000-8000-000000000003';
const bolId='00000000-0000-4000-8000-000000000005';
const podIds=['00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000102'];
const recipient='assigned@example.test',cc='driver@example.test';
const receipts=[], arr=[], confirmations=[];
let savedBol=null;
const now=()=>new Date().toISOString();
let currentPage;
try {
  const fixture=await visit(browser,{width:390,height:844},{
    multiStop:true, autoBroker:true, capturePod:true,
    configureStops(stops) {
      for (const [index,stop] of stops.entries()) {
        Object.assign(stop,{key:String(index+1).repeat(32)+'-1',autoBrokerArrivalEnabled:true,
          terminalRules:{sendDocument:index<2,awaitBrokerOk:index===0},terminalProgress:null,bolFiles:[],pods:[]});
      }
    },
    async intercept({req,url,route,stops}) {
      if (req.method()!=='POST') return false;
      const name=url.pathname.split('/').pop();
      const body=req.headers()['content-type']?.includes('application/json') ? req.postDataJSON() : {};
      const stop=stops.find(s=>s.key===(body.p_stop_key || body.stopKey || req.headers()['x-stop-key']));
      let data;
      switch(name) {
        case 'rr_driver_stop_arrive_notify':
          assert.ok(stop);arr.push(stop.key);Object.assign(stop,{terminalWorkflow:true,terminalProgress:{},arrivedAt:body.p_reported_at||now(),officeNotice:'queued',brokerArrivalNotice:'queued'});
          data=stop;break;
        case 'rr_driver_terminal_step': {
          assert.ok(stop);const action=body.p_action;confirmations.push([stop.key,action]);const g=stop.terminalProgress;
          if (action==='check_in') g.checkedInAt ||= now();
          else if (action==='handled') {assert.ok(g.checkedInAt);g.handledAt ||= now();}
          else if (action==='broker_ok') {assert.ok(receipts.some(r=>r.stopKey===stop.key));g.brokerOkAt ||= now();}
          else if (action==='complete') {
            assert.ok(g.handledAt);if (stop.terminalRules.awaitBrokerOk) assert.ok(g.brokerOkAt);
            if (stop.kind==='delivery') assert.equal(stop.pods.length,1);
            stop.doneAt ||= now();
          } else throw Error('Unexpected terminal action '+action);
          data=stop;break;
        }
        case 'rr_pickup_attachment_file':
          assert.equal(body.p_kind,'bol');
          assert.equal(stop.kind,'pickup');savedBol={id:bolId,load_id:loadId,kind:'bol',attachment_kind:body.p_kind,file_name:body.p_file_name,is_ready:true,sha256:body.p_sha256};
          stop.bolFiles=[{id:bolId,name:savedBol.file_name,attachedAt:now(),original:true}];data=savedBol;break;
        case 'rr_pickup_attachments': case 'rr_pickup_bol_list': data=savedBol?[savedBol]:[];break;
        case 'rr_driver_stop_mail_receipts': data=receipts;break;
        case 'rr_pickup_mail_status':
        case 'rr-pickup-packet': {
          assert.equal(stop,stops[0]);
          if (name==='rr-pickup-packet') {
            assert.deepEqual(body,{loadId,stopKey:stop.key,recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:true,documentIds:[bolId]});
            assert.equal(savedBol.id,bolId);
            assert.equal(receipts.length,0);
            receipts.push({stopKey:stop.key,documentId:bolId,status:'accepted',kind:'bol',at:now()});
          }
          const sent=receipts.find(r=>r.documentId===bolId);
          data={status:sent?'accepted':'ready',recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:true,sentAt:sent?.at||null,
            source:sent?'app':null,documentIds:sent?[bolId]:[],reason:null};break;
        }
        case 'rr-arrival-pod-mail': {
          assert.equal(stop.kind,'delivery');assert.equal(body.purpose,'delivery_review');
          assert.deepEqual(body.documentIds,stop.pods.map(p=>p.id));
          const id=body.documentIds[0];
          // The second delivery has a retryable previous attempt. It must
          // stay available for deliberate review even after entering history.
          assert.equal(body.recipient,recipient);
          if (stop.number===2 && !stop.doneAt) {
            assert.equal(body.statusOnly,true);data={status:'retry',recipient};break;
          }
          if (!body.statusOnly) {
            assert.ok(!receipts.some(r=>r.documentId===id));
            receipts.push({stopKey:stop.key,documentId:id,status:'accepted',kind:'pod',at:now()});
          }
          data={status:receipts.some(r=>r.documentId===id)?'accepted':'ready',recipient};break;
        }
        case 'save-assigned': {
          assert.equal(await req.headerValue('x-load-id'),loadId);
          assert.ok(await req.headerValue('x-request-id'));
          const uploadName=decodeURIComponent(await req.headerValue('x-file-name'));
          assert.equal(stop.kind,'delivery');
          assert.equal(await req.headerValue('content-type'),'application/pdf');
          assert.deepEqual(await podUploadBytes(req),Buffer.from('%PDF-1.4 Fixture signed '+stop.number));
          const id=podIds[stop.number-1];stop.pods=[{id,name:uploadName,original:true,rejected:false,attachedAt:now()}];
          data={loadId,documentId:id,stopKey:stop.key,review_status:'PENDING'};break;
        }
        default: return false;
      }
      await route.fulfill({json:data});return true;
    },
  });
  const {page,context,stops,check}=fixture;currentPage=page;
  async function btn(name){const b=page.getByRole('button',{name,exact:true}).first();await b.click();}
  await btn('Arrive at shipper');await btn('Confirm check-in');await btn('Loading done');
  const wizard=page.locator('[data-pickup-wizard]');
  await page.getByRole('dialog',{name:'BOL scanner'}).waitFor();
  await page.reload();await page.locator('[data-pickup-wizard="2"]').waitFor();
  assert.equal(await wizard.getByRole('button',{name:'Continue to photos',exact:true}).isEnabled(),false);
  const bol=await PDFDocument.create();
  bol.addPage().drawText('Fixture BOL');
  await wizard.getByLabel('Choose pickup BOL file').setInputFiles({name:'fixture-bol.pdf',mimeType:'application/pdf',buffer:Buffer.from(await bol.save())});
  await wizard.locator('[data-pickup-saved="bol"]').waitFor();
  assert.equal(await page.getByRole('dialog').count(),0);
  await btn('Continue to photos');await btn('Review & send');
  assert.equal(await wizard.getByRole('button',{name:'Finish without email'}).count(),0,'Required email cannot be skipped.');
  assert.equal(receipts.length,0);await btn('Send to broker');
  await wizard.getByRole('button',{name:'Broker gave OK'}).waitFor();
  assert.equal(stops[0].doneAt,null,'Email acceptance is not broker clearance.');
  assert.equal(receipts.length,1);
  await page.reload();await btn('Broker gave OK');
  assert.equal(stops[0].terminalProgress.brokerOkAt,undefined);
  await btn('Yes, broker approved');
  let dialog;
  for (let i=1;i<3;i++) {
    await btn('Arrive at receiver');await btn('Confirm check-in');await btn('Confirm unloaded');
    const scanner=page.getByRole('dialog',{name:'POD scanner'});
    await scanner.waitFor();
    await page.keyboard.press('Escape');
    await scanner.waitFor({state:'hidden'});
    const panel=page.locator('[id="rr-delivery-pod-'+loadId+'-'+stops[i].key+'"]');
    await panel.getByLabel('Choose signed POD file').setInputFiles({name:'delivery-'+i+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 Fixture signed '+i)});
    await panel.getByRole('button',{name:'Upload & email broker'}).click();await page.getByText('signed POD filed',{exact:false}).first().waitFor();
    assert.equal(stops[i].doneAt,null);
    assert.equal(receipts.length,2);
    assert.equal(receipts[1].documentId,podIds[0]);
    await btn('Complete delivery '+i);
    if (i===2) {
      dialog=page.getByRole('dialog',{name:'Email POD to broker'});
      await dialog.getByText('delivery-2.pdf',{exact:true}).waitFor();
      assert.equal(receipts.length,2);
      await dialog.getByRole('button',{name:'Send with POD'}).click();await dialog.getByText(/Submitted to the broker/).waitFor();
      await dialog.getByRole('button',{name:'Close',exact:true}).click();
    }
  }
  assert.equal(receipts.length,3);assert.deepEqual(arr,stops.map(s=>s.key));
  assert.equal(confirmations.filter(([,a])=>a==='complete').length,3);
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs || []),[]);
  check();await context.close();console.log('Terminal journey: resumed after refresh, BOL and broker OK, two delivery PODs and completion passed.');
} catch(e) {if(currentPage)console.error((await currentPage.locator('body').innerText()).slice(0,3800));throw e;}
finally {await browser.close();}
