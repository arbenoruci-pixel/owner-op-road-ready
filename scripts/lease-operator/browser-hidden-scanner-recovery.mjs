// Local synthetic records only. A saved scan in a collapsed load must never
// create an invisible native modal that blocks every tab on app launch.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const uid='00000000-0000-4000-8000-000000000001';
const operatorId='00000000-0000-4000-8000-000000000002';
const firstId='00000000-0000-4000-8000-000000000003';
const targetId='00000000-0000-4000-8000-000000000010';
const scope=JSON.stringify([uid,operatorId,targetId,'pickup-1','pickup']);
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const card=(page,number)=>page.getByText('Load #'+number,{exact:true}).locator('xpath=ancestor::details[1]');
const tabs=page=>page.getByRole('navigation',{name:'Operator tabs'});

async function fixture(serviceWorkers='allow',hideScannerOnCommit=false,startAction=null) {
  const now=new Date().toISOString(),old=new Date(Date.now()-86400000).toISOString();
  const startActions=[];
  const loads=[firstId,targetId,'00000000-0000-4000-8000-000000000020'].map((id,index)=>({
    id,operator_id:operatorId,load_number:['FIX-100','SAVED-HIDDEN','NEXT-300'][index],broker_name:'Fixture brokerage',
    status:'assigned',load_type:'FREIGHT',pickup_address:'100 Fixture Way, Chicago, IL 60601',
    delivery_address:'200 Fixture Way, Madison, WI 53703',billing_channel:'FIRSTLINE_FACTORED',
    broker_rules:{brokerEmail:'assigned@example.test'},steps:[],
  }));
  for(let index=0;index<9;index++)loads.push({...loads[0],id:`00000000-0000-4000-8000-${String(index+100).padStart(12,'0')}`,
    load_number:'HISTORY-'+index,status:'delivered'});
  if(startAction)loads.splice(1);
  const result=await visit(browser,{width:390,height:844},{owner:true,pickupTools:true,serviceWorkers,ready:startAction==='pod'?false:undefined,
    configureStops(stops){
      Object.assign(stops[0],{arrivedAt:now,terminalWorkflow:true,
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now,handledAt:startAction==='pickup'?null:now},bolFiles:[]});
      if(startAction==='pod'){
        stops[0].doneAt=now;
        Object.assign(stops[1],{arrivedAt:now,terminalWorkflow:true,terminalRules:{sendDocument:true,awaitBrokerOk:false},
          terminalProgress:{checkedInAt:now,handledAt:null},pods:[]});
      }
    },
    async beforeNavigate({context}){
      await context.addInitScript(()=>Object.defineProperty(navigator,'mediaDevices',{
        value:{getUserMedia:async()=>{throw new DOMException('Synthetic scanner fixture','NotAllowedError');}},
      }));
      if(hideScannerOnCommit)await context.addInitScript(()=>{
        // Fault injection at DOM insertion, after the parent's lazy-import
        // check but before the scanner's passive showModal effect can run.
        window.fixtureHiddenScannerCommits=0;
        for(const method of ['appendChild','insertBefore']){
          const native=Node.prototype[method];
          Node.prototype[method]=function(node,...args){
            const result=native.call(this,node,...args);
            if(node.matches?.('dialog[aria-label="BOL scanner"]')&&node.isConnected){
              const disclosure=node.parentElement.closest('details');
              if(disclosure){disclosure.open=false;window.fixtureHiddenScannerCommits++;}
            }
            return result;
          };
        }
      });
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_lease_open_driver_workspace'){
        await route.fulfill({json:[
          {id:'00000000-0000-4000-8000-000000000004',workspace_kind:'leased',carrier_user_id:uid,
            driver_user_id:'00000000-0000-4000-8000-000000000005',company_name:'Fixture carrier',driver_name:'Fixture Fatlum'},
          {id:operatorId,workspace_kind:'carrier',carrier_user_id:uid,driver_user_id:null,company_name:'Fixture own',driver_name:'Fixture owner'},
        ]});return true;
      }
      if(name==='rr_lease_loads'){await route.fulfill({json:loads});return true;}
      if(name==='rr_lease_driver_route'){
        const id=req.postDataJSON().p_load_id;
        const routeStops=stops.map((stop,index)=>({...stop,
          place:id===firstId?stop.place:id===targetId?(index?'Hidden Receiving':'Hidden Saved Pickup'):'Other '+id+' '+index,
          ...(id===targetId&&index===0?{arrivedAt:old,terminalProgress:{checkedInAt:old,handledAt:old}}:{}),
          ...(loads.find(load=>load.id===id)?.status==='delivered'?{arrivedAt:old,doneAt:old}:{}),
          ...(id.endsWith('020')?{arrivedAt:null,terminalProgress:{}}:{}),
        }));
        await route.fulfill({json:routeStops});return true;
      }
      if(name==='rr_pickup_mail_status'){
        await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;
      }
      if(['rr_driver_stop_mail_receipts','rr_lease_wallet_requirements','rr_lease_wallet_documents',
        'rr_lease_maintenance_receipt_history','rr_lease_driver_weekly_cost_rates','rr_driver_detention_stops',
        'rr_lease_own_pay_weeks'].includes(name)){
        await route.fulfill({json:[]});return true;
      }
      if(startAction&&['rr_driver_terminal_step','rr_driver_workflow_apply'].includes(name)){
        const stop=stops[startAction==='pod'?1:0],body=req.postDataJSON();
        assert.equal(body.p_load_id,firstId);assert.equal(body.p_stop_key,stop.key);assert.equal(body.p_action,'handled');
        startActions.push(body);
        stop.terminalProgress.handledAt=body.p_occurred_at||new Date().toISOString();
        await route.fulfill({json:name==='rr_driver_workflow_apply'?{requestId:body.p_request_id,stop}:stop});return true;
      }
      if(['rr_driver_terminal_step','rr_driver_workflow_apply','rr-pickup-packet','rr_lease_driver_stop_done','rr_lease_driver_stop_arrive',
        'rr_driver_stop_arrive_notify','rr_pickup_attachment_file'].includes(name))throw Error('No server mutation permitted: '+name);
      if(req.method()==='POST'&&/^\/api\/operator\/(bol|pod)/.test(url.pathname))throw Error('No file upload permitted.');
      return false;
    },
  });
  return {...result,startActions};
}

async function seedDraft(page) {
  await page.evaluate(async scope=>{
    const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1600;
    const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1200,1600);
    g.fillStyle='#123';g.font='44px sans-serif';g.fillText('SYNTHETIC SAVED BOL',100,150);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const file={__stopDocumentBlob:true,blob,name:'synthetic-hidden-draft.png',type:'image/png',lastModified:1};
    const request=indexedDB.open('road-ready-stop-documents-v1',1);
    const db=await new Promise((resolve,reject)=>{
      request.onupgradeneeded=()=>{
        const d=request.result;
        if(!d.objectStoreNames.contains('pending'))d.createObjectStore('pending',{keyPath:'key'}).createIndex('scope','scope',{unique:false});
        if(!d.objectStoreNames.contains('drafts'))d.createObjectStore('drafts',{keyPath:'scope'});
      };
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts','readwrite');
      tx.objectStore('drafts').put({scope,value:{pages:[{original:file,preview:file,width:1200,height:1600,
        corners:null,rotation:0,needsReview:true,hasSuggestedCrop:false,partialPage:false,smallPrintReview:false,issue:''}],
      waiting:[],selected:0,failedIndex:null,replaceIndex:null,uploadBatch:null},updatedAt:Date.now()});
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
  },scope);
}

async function draftBytes(page) {
  return page.evaluate(async scope=>{
    const request=indexedDB.open('road-ready-stop-documents-v1',1);
    const db=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    const draft=await new Promise((resolve,reject)=>{
      const read=db.transaction('drafts').objectStore('drafts').get(scope);
      read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);
    });db.close();
    if(!draft)return null;
    return {scope:draft.scope,pages:await Promise.all(draft.value.pages.map(async page=>{
      const describe=async file=>({name:file.name,type:file.type,size:file.blob.size,
        sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('')});
      return {original:await describe(page.original),preview:await describe(page.preview),width:page.width,height:page.height};
    }))};
  },scope);
}

async function assertTabsInteractive(page,label) {
  assert.equal(await page.locator('dialog:modal').count(),0,label+': no native modal without a visible user action.');
  const hits=await tabs(page).locator('button').evaluateAll(buttons=>buttons.map(button=>{
    const rect=button.getBoundingClientRect();
    return {name:button.textContent,hit:button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))};
  }));
  assert.ok(hits.every(hit=>hit.hit),label+': tabs must receive touch hit tests: '+JSON.stringify(hits));
  for(const name of ['PAY','DOCS','TRUCK','LOAD']){
    await button(tabs(page),name).tap();
    assert.equal(await button(tabs(page),name).getAttribute('aria-pressed'),'true',label+': '+name+' tap works.');
  }
}

try {
  const f=await fixture();
  const {page,context}=f;
  await card(page,'SAVED-HIDDEN').waitFor();
  assert.equal(await card(page,'SAVED-HIDDEN').evaluate(node=>node.open),false,'The saved scan belongs to a collapsed noncurrent load.');
  await seedDraft(page);
  const original=await draftBytes(page);
  assert.equal(original.pages.length,1);
  await page.reload();
  await page.locator('[aria-label="Saved BOL scan"]').waitFor({state:'attached',timeout:20000});
  assert.equal(await card(page,'SAVED-HIDDEN').evaluate(node=>node.open),false);
  await assertTabsInteractive(page,'Reload with hidden saved scan');
  assert.deepEqual(await draftBytes(page),original,'Reload and tab changes preserve every original/preview byte and the exact scope.');
  await card(page,'SAVED-HIDDEN').locator(':scope > summary').tap();
  await button(card(page,'SAVED-HIDDEN'),'Resume saved BOL scan').tap();
  const scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor({timeout:30000});
  const rect=await scanner.boundingBox();
  assert.ok(rect?.width>0&&rect?.height>0,'The explicit Resume action opens a visible scanner.');
  await button(scanner,'Close').tap();await button(scanner,'Save & close').tap();
  await scanner.waitFor({state:'hidden'});
  await assertTabsInteractive(page,'After explicit Resume and Save & close');
  assert.deepEqual(await draftBytes(page),original,'Reviewing and closing keeps the saved scan original bytes.');
  f.check();await context.close();
  console.log('Passed collapsed saved BOL recovery with 12 loads, 3 active, owner memberships, touch hit testing and original-byte retention.');

  // A user may collapse the load while the scanner chunk is downloading.
  const delayed=await fixture('block');
  const delayedPage=delayed.page;
  let release,seen;
  const gate=new Promise(resolve=>{release=resolve;});
  const requested=new Promise(resolve=>{seen=resolve;});
  const held=[];
  await delayedPage.route('**/_next/static/chunks/*.js',async route=>{
    held.push(route.request().url());seen();await gate;await route.continue();
  });
  const current=card(delayedPage,'FIX-100');
  await button(current,'Smart Scan').first().tap();
  let timeout;
  try {
    await Promise.race([requested,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('The lazy scanner import was not intercepted.')),8000);})]);
    await current.locator(':scope > summary').tap();
    assert.equal(await current.evaluate(node=>node.open),false);
  } finally {clearTimeout(timeout);release();}
  await delayedPage.waitForLoadState('networkidle');
  await assertTabsInteractive(delayedPage,'Collapsed during scanner import');
  if(!await current.evaluate(node=>node.open))await current.locator(':scope > summary').tap();
  await button(current,'Smart Scan').first().tap();
  const reopened=delayedPage.getByRole('dialog',{name:'BOL scanner'});
  await button(reopened,'Close camera').waitFor({timeout:30000});
  await button(reopened,'Close camera').tap();
  await reopened.waitFor({state:'hidden'});
  await assertTabsInteractive(delayedPage,'Explicit scanner action after cancelled launch');
  assert.ok(held.length>0);
  delayed.check();await delayed.context.close();
  console.log('Passed delayed scanner import followed by source collapse, safe cancellation and deliberate reopen.');

  const interrupted=await fixture('block',true);
  await seedDraft(interrupted.page);
  const retained=await draftBytes(interrupted.page);
  await interrupted.page.reload();
  await interrupted.page.locator('[aria-label="Saved BOL scan"]').waitFor({state:'attached',timeout:20000});
  const interruptedCard=card(interrupted.page,'SAVED-HIDDEN');
  await interruptedCard.locator(':scope > summary').tap();
  await button(interruptedCard,'Resume saved BOL scan').tap();
  await interrupted.page.waitForFunction(()=>window.fixtureHiddenScannerCommits===1);
  await interrupted.page.waitForFunction(()=>!document.querySelector('dialog[aria-label="BOL scanner"]'));
  await assertTabsInteractive(interrupted.page,'Disclosure closed during scanner mount');
  assert.deepEqual(await draftBytes(interrupted.page),retained,'The final modal guard never rewrites or discards a recovering draft.');
  interrupted.check();await interrupted.context.close();
  console.log('Passed disclosure closure between scanner insertion and showModal, with exact saved originals retained.');

  for(const kind of ['pickup','pod']){
    const started=await fixture('block',false,kind);
    const label=kind==='pickup'?'BOL scanner':'POD scanner';
    await button(started.page,kind==='pickup'?'Loading done':'Unloading done').tap();
    const scanner=started.page.getByRole('dialog',{name:label,exact:true});
    await button(scanner,'Close camera').waitFor({timeout:30000});
    assert.ok(await scanner.evaluate(node=>node.matches(':modal')&&node.getBoundingClientRect().height>0),label+' opens visibly from the deliberate stop action.');
    await button(scanner,'Close camera').tap();await scanner.waitFor({state:'hidden'});
    const panel=started.page.locator(kind==='pickup'?'[data-pickup-wizard]':'[data-delivery-wizard]').first();
    await button(panel,'Back').tap();
    await button(panel,'Continue to files').tap();
    await button(panel,'Smart Scan').waitFor();
    assert.equal(await started.page.locator('dialog:modal').count(),0,'Returning to Files never relaunches a cancelled '+label+'.');
    assert.equal(started.startActions.length,1,'Returning to Files preserves the original handled time.');
    started.check();await started.context.close();
  }
  console.log('Passed deliberate Loading done and Unloading done scanner launches, cancellation and Files return without retiming or relaunch.');
} finally {await browser.close();}
