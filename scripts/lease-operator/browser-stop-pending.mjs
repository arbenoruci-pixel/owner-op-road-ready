// Real driver UI and IndexedDB queue, simulated Supabase responses only.
// visit() rejects non-local servers and blocks every unhandled remote request.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const engine=process.env.TEST_ENGINE||'chromium';
const viewport={width:375,height:812};
const browser=engine==='webkit'?null:await playwright.chromium.launch({
  headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,
  args:process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[],
});
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const loadId=id(3),recipient='assigned@example.test',cc='driver@example.test';
const now=()=>new Date().toISOString();

// Read the actual committed records without injecting queue state.
async function commands(){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('road-ready-operator-workflow-v1');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  try{
    return await new Promise((resolve,reject)=>{
      const req=db.transaction('commands','readonly').objectStore('commands').getAll();
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  }finally{db.close();}
}

async function finish(type){
  const delivery=type==='delivery',kind=delivery?'pod':'bol';
  const stopKey=(delivery?'2':'1').repeat(32)+'-1';
  const docs=[],bytes=new Map(),lumpers=[],mail=[],completions=[];
  let release,accepted=false;
  const hold=new Promise(resolve=>{release=resolve;});
  const status=()=>({status:accepted?'accepted':'ready',recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:false,
    source:accepted?'app':null,sentAt:accepted?now():null,documentIds:accepted?docs.map(doc=>doc.id):[]});
  // WebKit needs a fresh, temporary profile for its IndexedDB thumbnail blobs.
  const profile=engine==='webkit'?await playwright.webkit.launchPersistentContext('',{
    headless:true,isMobile:true,hasTouch:true,viewport,serviceWorkers:'block',
  }):undefined;
  const {page,context,check}=await visit(browser,viewport,{
    context:profile,pickupTools:true,
    configureStops(stops){
      if(delivery)Object.assign(stops[0],{doneAt:now(),bolFiles:[]});
      Object.assign(stops[delivery?1:0],{key:stopKey,arrivedAt:now(),terminalWorkflow:true,
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},
        [delivery?'pods':'bolFiles']:Array.from({length:7},(_,i)=>({id:id(101+i),name:kind+'-'+i+'.png',attachedAt:now(),original:true,rejected:false}))});
    },
    async beforeNavigate({page}){
      const images=await page.evaluate(()=>Array.from({length:7},(_,i)=>{
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        canvas.width=canvas.height=16;
        ctx.fillText(String(i+1),1,12);
        return canvas.toDataURL('image/png').split(',')[1];
      }));
      images.forEach((encoded,i)=>{
        const body=Buffer.from(encoded,'base64');
        bytes.set(id(101+i),encoded);
        docs.push({id:id(101+i),load_id:loadId,kind,attachment_kind:kind,file_name:kind+'-'+i+'.png',
          mime_type:'image/png',byte_size:body.length,sha256:createHash('sha256').update(body).digest('hex'),
          created_at:now(),is_ready:true,is_current:true,operator_visible:true,chunk_count:1,storage_backend:'database'});
      });
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      const reply=async json=>{await route.fulfill({json});return true;};
      if(name==='app-version.json')return reply({});
      if(['rr_lease_settlements','rr_lease_settlement_totals','rr_lease_wallet_documents','rr_lease_wallet_requirements',
        'rr_lease_adjustments','rr_lease_driver_weekly_cost_rates','rr_lease_maintenance_receipt_history','rr_broker_driver_requirements_for_load'].includes(name))return reply([]);
      if(name==='rr_lease_documents' && req.method()==='GET')return reply(docs);
      if(name==='rr_lease_download_chunk')return reply(bytes.get(req.postDataJSON().p_document_id));
      if(name==='rr_driver_stop_mail_receipts')return reply(accepted?docs.map(doc=>({stopKey,documentId:doc.id,kind,status:'accepted',at:now()})):[]);
      if(name==='rr_pickup_attachments')return reply(delivery?[]:docs);
      if(name==='rr_pickup_mail_status')return reply(status());
      if(name==='rr_driver_delivery_lumpers')return reply(lumpers);
      if(name==='rr_driver_delivery_lumper_save'){
        const body=req.postDataJSON();
        assert.ok(delivery && body.p_stop_key===stopKey && body.p_payer==='none');
        const saved={load_id:loadId,stop_key:stopKey,payer:'none',amount_cents:0};
        lumpers.push(saved);return reply(saved);
      }
      if(name==='rr-pickup-packet'||name==='rr-arrival-pod-mail'){
        const body=req.postDataJSON();
        assert.equal(name,delivery?'rr-arrival-pod-mail':'rr-pickup-packet');
        assert.equal(body.loadId,loadId);assert.equal(body.stopKey,stopKey);assert.equal(body.recipient,recipient);
        // Removing the last page briefly checks the six-file selection.
        // The actual submission must contain all seven after Undo.
        if(body.statusOnly && delivery && body.documentIds.length===6){
          assert.deepEqual([...body.documentIds].sort(),docs.slice(0,6).map(doc=>doc.id));
          return reply(status());
        }
        assert.deepEqual([...body.documentIds].sort(),docs.map(doc=>doc.id));
        if(body.statusOnly)return reply(status());
        mail.push(body);
        await hold;
        accepted=true;return reply(status());
      }
      if(name==='rr_driver_workflow_apply'){
        const body=req.postDataJSON();
        assert.equal(body.p_load_id,loadId);assert.equal(body.p_stop_key,stopKey);
        assert.equal(body.p_action,'complete');
        assert.ok(accepted,'The server cannot complete before the mail receipt.');
        completions.push(body);
        const stop=stops.find(s=>s.key===stopKey);
        stop.doneAt=now();
        return reply({requestId:body.p_request_id,stop});
      }
      return false;
    },
  });
  try{
    const panel=page.locator('[data-'+type+'-wizard]').first();
    await panel.locator('[data-'+type+'-saved="'+kind+'"]').nth(6).waitFor({state:'attached'});
    const fileLabel=kind.toUpperCase();
    const action=name=>panel.getByRole('button',{name,exact:true});
    const tiles=panel.locator('[data-grid] [data-'+type+'-saved="'+kind+'"]');
    assert.equal(await tiles.count(),7);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await action('Edit '+fileLabel+' files').tap();
    await action('Remove '+fileLabel+' 7').tap();
    await action('Undo').tap();
    await action('Done editing '+fileLabel+' files').tap();
    assert.equal(await tiles.count(),7);
    if(delivery){
      assert.ok(await action('Finish').isDisabled());
      await action('No').tap();
    }
    const pending=panel.getByText('Finish saved · Sync pending',{exact:true});
    await Promise.all([
      page.waitForRequest(req=>req.method()==='POST' && /\/(rr-pickup-packet|rr-arrival-pod-mail)$/.test(req.url()) && !req.postDataJSON().statusOnly),
      panel.getByRole('button',{name:'Finish',exact:true}).tap(),
      pending.waitFor(),
    ]);
    await panel.getByRole('button',{name:'Check status'}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Finish',exact:true}).count(),0);
    const entries=await page.evaluate(commands);
    const send=entries.find(row=>row.kind==='send');
    const done=entries.filter(row=>row.action==='complete');
    assert.equal(done.length,1);
    assert.ok(send && done[0].dependencies.includes(send.requestId));
    assert.equal(send.state,'sending');
    assert.equal(done[0].state,'pending');
    assert.equal(completions.length,0);
    assert.equal(lumpers.length,delivery?1:0);
    assert.doesNotMatch(await page.locator('body').innerText(),/Could not (verify|confirm) this step/i);
    const applied=page.waitForResponse(res=>res.url().endsWith('/rr_driver_workflow_apply'));
    release();
    assert.ok((await applied).ok());
    await pending.waitFor({state:'hidden'});
    await page.waitForLoadState('networkidle');
    const final=await page.evaluate(commands);
    assert.equal(final.find(row=>row.requestId===send.requestId)?.state,'confirmed');
    assert.equal(final.find(row=>row.requestId===done[0].requestId)?.state,'confirmed');
    assert.doesNotMatch(await page.locator('body').innerText(),/Could not (verify|confirm) this step|Finish saved · Sync pending/i,
      'No pending receipt should remain beside an already completed stop.');
    assert.equal(mail.length,1);
    assert.deepEqual(completions.map(row=>row.p_request_id),[done[0].requestId]);
    check();
    console.log(engine+' '+type+': 7 files, saved pending, one email and one confirmed Finish.');
  }catch(error){
    console.error(type,(await page.locator('body').innerText()).slice(-1600),{mail:mail.length,completions:completions.length});
    throw error;
  }finally{release();await context.close();}
}

try{await finish('pickup');await finish('delivery');}finally{await browser?.close();}
