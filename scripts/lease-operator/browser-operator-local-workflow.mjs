// Real mobile MyLoad UI with synthetic endpoints only. Every document and
// email below stays inside the fixture; no production record is changed.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit,podUploadBytes} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:['--no-sandbox']});
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
const loadId='00000000-0000-4000-8000-000000000003',operatorId='00000000-0000-4000-8000-000000000002';
const recipient='assigned@example.test',cc='driver@example.test';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const serverDocuments=new Map(),workflowReceipts=new Map(),emails=[],uploads=[],actions=[];
let pickupReceipt=null,podReceipt=null,warmMail=0,dropUpload=true,dropEmail=true,offline=false;

async function poll(check,label,timeout=45000){
  const start=Date.now();
  while(Date.now()-start<timeout){if(await check())return;await new Promise(resolve=>setTimeout(resolve,200));}
  throw Error('Timed out: '+label);
}
async function stored(page){
  return page.evaluate(async()=>{
    async function read(name,store){
      const db=await new Promise((resolve,reject)=>{const request=indexedDB.open(name,1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
      if(!db.objectStoreNames.contains(store)){db.close();return [];}
      const rows=await new Promise((resolve,reject)=>{const request=db.transaction(store).objectStore(store).getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});db.close();return rows;
    }
    const commands=await read('road-ready-operator-workflow-v1','commands');
    const originals=await read('road-ready-stop-documents-v1','pending');
    const files=await Promise.all(originals.map(async row=>({id:row.id,scope:row.scope,name:row.file.name,size:row.file.blob.size,
      type:row.file.type,ready:row.ready,queued:row.queued,synced:row.synced,
      hash:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await row.file.blob.arrayBuffer())),byte=>byte.toString(16).padStart(2,'0')).join('')})));
    return {commands,files};
  });
}
async function waitForShell(page){
  await poll(async()=>page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration('/operator');
    if(!registration?.active)return false;
    const result=await new Promise(resolve=>{
      const channel=new MessageChannel(),timer=setTimeout(()=>resolve(null),1500);
      channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(event.data);};
      registration.active.postMessage({type:'RR_OPERATOR_OFFLINE_STATUS'},[channel.port2]);
    });
    return result?.ready===true;
  }),'normal app shell and scanner chunks prepared',60000);
}
async function scanPage(page,purpose,image){
  const scanner=page.getByRole('dialog',{name:purpose==='pickup'?'BOL scanner':'POD scanner',exact:true});
  await scanner.waitFor({timeout:30000});
  assert.equal(await scanner.evaluate(node=>node.matches(':modal')),true,'the explicit handling action opens a visible scanner');
  await button(scanner,'Import').tap();
  await scanner.locator('input[type=file]').setInputFiles({name:purpose+'-offline-original.jpg',mimeType:'image/jpeg',buffer:Buffer.from(image,'base64')});
  await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor({timeout:60000});
  await button(scanner,purpose==='pickup'?'Save BOL':'Upload POD').tap();
  await scanner.waitFor({state:'hidden',timeout:30000});
  assert.equal(await page.locator('dialog:modal').count(),0,'saving a local scan closes its visible modal');
}

let fixture,page,context;
try {
  fixture=await visit(browser,{width:390,height:844},{owner:true,pickupTools:true,capturePod:true,serviceWorkers:'allow',
    configureStops(stops){
      for(const stop of stops)Object.assign(stop,{terminalWorkflow:true,terminalProgress:{},bolFiles:[],pods:[],
        terminalRules:{sendDocument:true,awaitBrokerOk:stop.kind==='pickup'},workflowRouteVersion:'initial',workflowDriverVersion:'initial'});
    },
    async beforeNavigate({context}){
      await context.addInitScript(()=>Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{throw new DOMException('Synthetic offline camera fixture','NotAllowedError');}}}));
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      if(['rr_lease_wallet_documents','rr_lease_wallet_requirements','rr_lease_adjustments','rr_lease_driver_weekly_cost_rates',
        'rr_lease_maintenance_receipt_history','rr_lease_own_pay_weeks','rr_driver_quarter_activity','rr_driver_quarter_legacy_loads',
        'rr_lease_owner_legacy_loads'].includes(name)){await route.fulfill({json:[]});return true;}
      if(name==='rr_pickup_mail_status'){
        warmMail++;
        await route.fulfill({json:pickupReceipt||{status:stops[0].terminalProgress.handledAt?'ready':'unavailable',
          reason:stops[0].terminalProgress.handledAt?null:'Confirm loading first.',recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:true,
          documentIds:[],sentParts:0,parts:0}});return true;
      }
      if(name==='rr_pickup_attachments'||name==='rr_pickup_bol_list'){
        await route.fulfill({json:[...serverDocuments.values()].filter(doc=>doc.stopKey===stops[0].key)});return true;
      }
      if(name==='rr_lease_documents'){
        let documents=[...serverDocuments.values()];
        const kind=url.searchParams.get('kind');if(kind?.startsWith('eq.'))documents=documents.filter(doc=>doc.kind===kind.slice(3));
        const selection=url.searchParams.get('id');if(selection)documents=documents.filter(doc=>selection.includes(doc.id));
        await route.fulfill({json:req.headers().accept?.includes('vnd.pgrst.object')?documents[0]||null:documents});return true;
      }
      if(name==='rr_lease_download_chunk'){
        const doc=[...serverDocuments.values()].find(doc=>doc.id===req.postDataJSON().p_document_id);
        assert.ok(doc,'only synthetic saved originals can be downloaded');await route.fulfill({json:doc.base64});return true;
      }
      if(name==='rr_driver_workflow_apply'){
        assert.equal(offline,false,'offline driver taps must never issue server mutations');
        const body=req.postDataJSON();assert.equal(body.p_load_id,loadId);assert.equal(body.p_operator_id,operatorId);
        const stop=stops.find(stop=>stop.key===body.p_stop_key);assert.ok(stop);
        if(!workflowReceipts.has(body.p_request_id)){
          actions.push(body);
          const field={check_in:'checkedInAt',handled:'handledAt',broker_ok:'brokerOkAt'}[body.p_action];
          if(field)stop.terminalProgress[field]||=body.p_occurred_at;
          if(body.p_action==='arrive')stop.arrivedAt||=body.p_occurred_at;
          if(body.p_action==='broker_ok')assert.equal(body.p_payload.confirmed,true,'broker approval requires the deliberate driver confirmation');
          if(body.p_action==='complete'){
            assert.ok(stop.kind==='pickup'?pickupReceipt?.status==='accepted':podReceipt?.status==='accepted','server completion follows the actual email acknowledgement');
            if(stop.terminalRules.awaitBrokerOk)assert.ok(stop.terminalProgress.brokerOkAt);
            stop.doneAt||=body.p_occurred_at;
          }
          workflowReceipts.set(body.p_request_id,{requestId:body.p_request_id,action:body.p_action,occurredAt:body.p_occurred_at,
            appliedAt:new Date().toISOString(),replayed:false,stop:structuredClone(stop)});
        }
        await route.fulfill({json:workflowReceipts.get(body.p_request_id)});return true;
      }
      if(name==='rr_pickup_attachment_file'){
        assert.equal(offline,false);const body=req.postDataJSON(),bytes=Buffer.from(body.p_base64,'base64');
        assert.equal(body.p_sha256,digest(bytes));assert.equal(body.p_load_id,loadId);assert.equal(body.p_stop_key,stops[0].key);
        uploads.push({purpose:'pickup',requestId:body.p_request_id,hash:digest(bytes),size:bytes.length});
        if(!serverDocuments.has(body.p_request_id)){
          const document={id:randomUUID(),load_id:loadId,stopKey:stops[0].key,kind:body.p_kind==='bol'?'bol':'supporting',attachment_kind:body.p_kind,
            file_name:body.p_file_name,mime_type:body.p_mime,byte_size:bytes.length,sha256:body.p_sha256,is_ready:true,operator_visible:true,
            storage_backend:'database',chunk_count:1,base64:body.p_base64};
          serverDocuments.set(body.p_request_id,document);
          if(body.p_kind==='bol')stops[0].bolFiles.push({id:document.id,name:document.file_name,original:true,attachedAt:new Date().toISOString()});
        }
        if(dropUpload){dropUpload=false;await route.fulfill({status:503,json:{message:'Synthetic lost upload acknowledgement'}});return true;}
        await route.fulfill({json:serverDocuments.get(body.p_request_id)});return true;
      }
      if(url.pathname==='/api/operator/pod/save-assigned'){
        assert.equal(offline,false);const bytes=await podUploadBytes(req),headers=req.headers(),id=headers['x-request-id'];
        assert.equal(headers['x-load-id'],loadId);assert.equal(headers['x-stop-key'],stops[1].key);
        uploads.push({purpose:'delivery',requestId:id,hash:digest(bytes),size:bytes.length});
        if(!serverDocuments.has(id)){
          const document={id:randomUUID(),load_id:loadId,stopKey:stops[1].key,kind:'pod',attachment_kind:'pod',file_name:decodeURIComponent(headers['x-file-name']),
            mime_type:headers['content-type'],byte_size:bytes.length,sha256:digest(bytes),is_ready:true,operator_visible:true,
            storage_backend:'database',chunk_count:1,base64:bytes.toString('base64')};
          serverDocuments.set(id,document);stops[1].pods.push({id:document.id,name:document.file_name,original:true,rejected:false,attachedAt:new Date().toISOString()});
        }
        await route.fulfill({json:{documentId:serverDocuments.get(id).id,loadId,stopKey:stops[1].key,review_status:'PENDING'}});return true;
      }
      if(name==='rr-pickup-packet'){
        assert.equal(offline,false);const body=req.postDataJSON();assert.equal(body.recipient,recipient);assert.equal(body.cc,cc);
        assert.equal(body.documentIds.length,2);assert.ok(body.documentIds.every(id=>[...serverDocuments.values()].some(doc=>doc.id===id)));
        emails.push({purpose:'pickup',body});pickupReceipt={status:'accepted',recipient,cc,source:'app',loadNumber:'FIX-100',awaitBrokerOk:true,
          sentAt:new Date().toISOString(),sentParts:1,parts:1,documentIds:body.documentIds,count:body.documentIds.length};
        if(dropEmail){dropEmail=false;await route.fulfill({status:503,json:{message:'Synthetic lost email acknowledgement'}});return true;}
        await route.fulfill({json:pickupReceipt});return true;
      }
      if(name==='rr-arrival-pod-mail'){
        assert.equal(offline,false);const body=req.postDataJSON();assert.equal(body.recipient,recipient);assert.equal(body.purpose,'delivery_review');
        if(body.statusOnly){await route.fulfill({json:{status:podReceipt?'accepted':'ready',recipient}});return true;}
        assert.equal(body.documentIds.length,1);assert.ok([...serverDocuments.values()].some(doc=>doc.id===body.documentIds[0]&&doc.kind==='pod'));
        emails.push({purpose:'delivery',body});podReceipt={status:'accepted',recipient,documentIds:body.documentIds};
        await route.fulfill({json:podReceipt});return true;
      }
      if(name==='rr_driver_stop_mail_receipts'){
        await route.fulfill({json:emails.flatMap(email=>email.body.documentIds.map(id=>({stopKey:email.purpose==='pickup'?stops[0].key:stops[1].key,
          documentId:id,kind:email.purpose==='pickup'?'bol':'pod',status:'accepted',at:new Date().toISOString()})))});return true;
      }
      if(['rr_driver_terminal_step','rr_lease_driver_stop_done','rr_lease_driver_stop_arrive','rr_driver_stop_arrive_notify'].includes(name))
        throw Error('The local workflow must use its immutable request endpoint: '+name);
      return false;
    },
  });
  ({page,context}=fixture);page.setDefaultTimeout(15000);
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1400;
    const draw=canvas.getContext('2d');draw.fillStyle='#fff';draw.fillRect(0,0,1000,1400);draw.fillStyle='#152030';
    draw.font='bold 48px sans-serif';draw.fillText('SYNTHETIC OFFLINE ORIGINAL',50,120);
    draw.font='30px sans-serif';for(let line=0;line<14;line++)draw.fillText('Signed fixture item '+(line+1)+' · Quantity 4',50,230+line*60);
    draw.fillText('Signature: FIXTURE DRIVER',50,1220);return canvas.toDataURL('image/jpeg',.9).split(',')[1];
  });
  await poll(()=>warmMail>0,'verified pickup routing warmed');await waitForShell(page);
  const shape=await page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button').allTextContents();
  offline=true;await context.setOffline(true);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await button(page,'Arrive at shipper').tap();
  let pickup=page.locator('[data-pickup-wizard]').first();
  await button(pickup,'Confirm check-in').tap();await button(pickup,'Loading done').tap();
  await scanPage(page,'pickup',image);
  await pickup.getByLabel('Choose pickup Cargo file',{exact:true}).setInputFiles({name:'offline-cargo.jpg',mimeType:'image/jpeg',buffer:Buffer.from(image,'base64')});
  await pickup.locator('[data-pickup-saved="cargo"]').waitFor();
  await button(pickup,'Preview Cargo 1').tap();
  const preview=page.getByRole('dialog',{name:'offline-cargo.jpg',exact:true});await preview.waitFor();
  await preview.locator('img').evaluate(node=>node.decode());await button(preview,'Close').tap();
  await button(pickup,'Review pickup').tap();
  assert.match(await pickup.innerText(),new RegExp(recipient.replaceAll('.','\\.')));
  await button(pickup,'Continue to finish').tap();await button(pickup,'Send documents & finish pickup').tap();
  await button(pickup,'Broker gave OK').tap();await button(pickup,'Yes, broker approved').tap();
  await button(page,'Arrive at receiver').tap();
  let delivery=page.locator('[data-delivery-wizard]').first();
  await button(delivery,'Confirm check-in').tap();await button(delivery,'Unloading done').tap();
  await scanPage(page,'delivery',image);
  await button(delivery,'Review delivery').tap();await button(delivery,'Continue to finish').tap();
  await button(delivery,'Send POD & finish delivery').tap();
  await poll(async()=>{const state=await stored(page);return state.commands.filter(command=>command.action==='complete').length===2;},'both completed steps saved locally');
  const before=await stored(page);
  assert.equal(before.files.length,3);assert.ok(before.files.every(file=>file.ready&&file.queued));
  assert.equal(before.commands.filter(command=>command.kind==='send').length,2);
  assert.ok(before.commands.every(command=>command.state==='pending'));
  assert.equal(emails.length,0);assert.equal(uploads.length,0);assert.equal(actions.length,0);
  assert.equal(fixture.stops[0].doneAt,null);assert.equal(fixture.stops[1].doneAt,null);
  assert.deepEqual(await page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button').allTextContents(),shape);
  assert.equal(await page.getByText('Saved information',{exact:true}).count(),0,'offline keeps the same application');
  assert.equal(await page.locator('dialog:modal').count(),0,'completed scans cannot leave an invisible modal');
  const browserErrors=[];await page.close();page=await context.newPage();page.on('pageerror',error=>browserErrors.push(error.message));page.setDefaultTimeout(15000);
  await page.goto(origin+'/operator',{waitUntil:'domcontentloaded',timeout:30000});
  await page.getByRole('navigation',{name:'Operator tabs'}).waitFor();
  assert.deepEqual(await page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button').allTextContents(),shape);
  const reopened=await stored(page);
  assert.deepEqual(reopened.commands.map(command=>[command.requestId,command.occurredAt,command.kind,command.action]),before.commands.map(command=>[command.requestId,command.occurredAt,command.kind,command.action]));
  assert.deepEqual(reopened.files.map(file=>[file.id,file.hash,file.size]),before.files.map(file=>[file.id,file.hash,file.size]));
  assert.equal(await page.getByText('Saved information',{exact:true}).count(),0);
  assert.equal(await page.locator('dialog:modal').count(),0);
  offline=false;await context.setOffline(false);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await poll(async()=>{const state=await stored(page);return state.commands.length===before.commands.length&&state.commands.every(command=>command.state==='confirmed');},'every original, email and completion reconciled',75000);
  const after=await stored(page);
  for(const command of before.commands.filter(command=>command.kind==='workflow')){
    const actual=actions.find(action=>action.p_request_id===command.requestId);assert.ok(actual);
    assert.equal(actual.p_occurred_at,command.occurredAt,'server keeps the time of the offline driver tap');
  }
  assert.equal(emails.filter(email=>email.purpose==='pickup').length,1);assert.equal(emails.filter(email=>email.purpose==='delivery').length,1);
  assert.equal(serverDocuments.size,3);
  for(const file of before.files){
    const requests=uploads.filter(upload=>upload.requestId===file.id);assert.ok(requests.length>0);
    assert.ok(requests.every(upload=>upload.hash===file.hash&&upload.size===file.size),'replay keeps the exact reviewed original');
  }
  assert.ok(uploads.length>3,'the intentionally lost upload receipt exercised replay with the same ID');
  assert.ok(after.files.every(file=>file.synced));assert.deepEqual(browserErrors,[]);fixture.check();
  console.log(JSON.stringify({passed:true,driverSteps:actions.length,files:serverDocuments.size,emailSubmissions:emails.length,
    checks:['same mobile UI offline','arrival and handling timestamps saved locally','explicit Loading done and Unloading done open visible scanners',
      'scanner photos, cargo and originals saved without networking','offline review and truthful queued email','explicit broker approval',
      'both stops finish locally','closed tab reopens offline with exact request IDs and originals','automatic ordered replay',
      'lost upload acknowledgement reuses original ID and bytes','lost email acknowledgement reconciles without duplicate send']},null,2));
}catch(error){
  if(page&&!page.isClosed()){
    console.error((await page.locator('body').innerText()).slice(0,9000));
    console.error(JSON.stringify(await stored(page).catch(()=>null),null,2).slice(0,15000));
  }
  throw error;
}finally{await context?.close();await browser.close();}
