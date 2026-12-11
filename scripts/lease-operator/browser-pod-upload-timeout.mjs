// Real delivery wizard and scanner; only synthetic accounts, originals and API
// receipts. The first upload reaches the server but its response never arrives.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit,podUploadBytes} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const loadId='00000000-0000-4000-8000-000000000003';
const documentId='00000000-0000-4000-8000-000000000046';
const stopKey='2'.repeat(32)+'-1';
const recipient='assigned@example.test';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const stamp=()=>new Date().toISOString();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function observed(predicate){for(let i=0;i<160&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,50));assert.ok(predicate());}
async function visiblePanel(page){
  const panel=page.locator('[data-delivery-wizard]').first();
  for(let i=0;i<4;i++){
    if(await panel.isVisible())return panel;
    for(const parent of await page.locator('details').filter({has:panel}).all()){
      if(!await parent.evaluate(node=>node.open))await parent.locator(':scope > summary').tap();
    }
  }
  await panel.waitFor();return panel;
}

const calls=[],docs=[],mailPosts=[],completions=[];
let saved;
try {
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,capturePod:true,
    configureStops(stops){
      Object.assign(stops[0],{doneAt:stamp(),bolFiles:[]});
      Object.assign(stops[1],{key:stopKey,arrivedAt:stamp(),terminalWorkflow:true,
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:stamp(),handledAt:stamp()},pods:[]});
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      const reply=async data=>{await route.fulfill({json:data});return true;};
      if(name==='rr_lease_documents')return reply(docs);
      if(name==='rr_driver_stop_mail_receipts')return reply([]);
      if(url.pathname==='/api/operator/pod/save-assigned'){
        const headers=req.headers(),bytes=await podUploadBytes(req);
        assert.ok(bytes.length);assert.equal(headers['x-load-id'],loadId);assert.equal(headers['x-stop-key'],stopKey);
        assert.equal(headers['content-type'],'application/pdf');assert.ok(headers['x-request-id']);
        const request={id:headers['x-request-id'],name:decodeURIComponent(headers['x-file-name']),sha256:digest(bytes),bytes:bytes.length};
        calls.push(request);
        if(calls.length===1){
          saved={id:documentId,load_id:loadId,kind:'pod',attachment_kind:'pod',file_name:request.name,mime_type:'application/pdf',
            byte_size:bytes.length,sha256:request.sha256,created_at:stamp(),is_ready:true,operator_visible:true,chunk_count:1,storage_backend:'database'};
          return true; // Accepted original, lost confirmation. No automatic resend.
        }
        assert.deepEqual(request,calls[0],'manual retry must preserve the rendered PDF, filename, request identity and stop');
        assert.equal(calls.length,2,'only the driver-requested retry can repeat the request');
        docs.push(saved);
        stops[1].pods.push({id:documentId,name:saved.file_name,original:true,rejected:false,attachedAt:saved.created_at});
        return reply({documentId,loadId,stopKey,review_status:'PENDING',orphan:false});
      }
      if(name==='rr-arrival-pod-mail'){
        const data=req.postDataJSON();
        if(!data.statusOnly){mailPosts.push(data);throw Error('POD upload recovery cannot send broker email.');}
        return reply({status:'ready',recipient});
      }
      if(name==='rr_driver_terminal_step'){completions.push(req.postDataJSON());throw Error('POD upload recovery cannot complete the delivery.');}
      return false;
    },
  });
  const {page,context}=fixture;
  try {
    await page.evaluate(()=>Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{throw new DOMException('Synthetic import','NotAllowedError');}}}));
    const image=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1400;
      const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1000,1400);g.fillStyle='#14283d';g.font='bold 36px sans-serif';g.fillText('SYNTHETIC SIGNED DELIVERY',70,100);
      g.font='24px sans-serif';for(let i=0;i<20;i++)g.fillText('Delivered fixture item '+(i+1)+'   Quantity 123',70,190+i*45);
      g.fillText('Signature: Demo receiver',70,1260);return canvas.toDataURL('image/jpeg',.92).split(',')[1];
    });
    const open=async()=>{const panel=await visiblePanel(page);await button(panel,'Smart Scan').tap();const scanner=page.getByRole('dialog',{name:'POD scanner',exact:true});await scanner.waitFor();return scanner;};
    let scanner=await open();await button(scanner,'Import').tap();
    await scanner.locator('input[type=file]').setInputFiles({name:'signed-delivery.jpg',mimeType:'image/jpeg',buffer:Buffer.from(image,'base64')});
    await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor({timeout:60000});
    await scanner.getByText('Saved on this phone · upload to share with the office',{exact:true}).waitFor();
    await page.clock.install();await button(scanner,'Upload POD').tap();await observed(()=>calls.length===1);
    assert.equal(await button(scanner,'Close').isDisabled(),true,'close is protected only while the bounded request is active');
    await page.clock.fastForward(46000);
    await scanner.getByRole('alert').filter({hasText:'Upload status is not confirmed'}).waitFor();
    assert.equal(await button(scanner,'Close').isEnabled(),true);
    assert.equal(await button(scanner,'Upload POD').isEnabled(),true);
    assert.equal(calls.length,1);assert.deepEqual(mailPosts,[]);assert.deepEqual(completions,[]);
    await button(scanner,'Close').tap();await button(scanner,'Save & close').tap();await scanner.waitFor({state:'hidden'});
    scanner=await open();await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor();
    await button(scanner,'Upload POD').tap();await scanner.waitFor({state:'hidden',timeout:15000});
    const panel=await visiblePanel(page);
    await panel.locator('[data-delivery-saved="pod"]').waitFor();
    assert.equal(calls.length,2);assert.equal(docs.length,1);assert.deepEqual(calls[1],calls[0]);
    assert.equal(await button(panel,'Review delivery').isEnabled(),true);
    assert.deepEqual(mailPosts,[]);assert.deepEqual(completions,[]);fixture.check();
    console.log('PASS — Stalled POD upload aborts after its deadline; Close and retry recover; Save/reopen keeps the same PDF/hash/request/stop; one acknowledged original and no automatic upload, email or completion.');
  } catch(error){console.error(await page.locator('body').innerText());throw error;}
  finally {await context.close();}
} finally {await browser.close();}
