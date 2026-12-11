// Local-only mobile regression. All accounts, documents, file bytes, receipts,
// uploads and email responses are synthetic; unhandled external traffic fails.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const args=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args});
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const loadId=id(3),operatorId=id(2),pickupKey='1'.repeat(32)+'-1',deliveryKey='2'.repeat(32)+'-1';
const recipient='assigned@example.test',cc='driver@example.test';
const now=()=>new Date().toISOString();
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const screenshotDir=process.env.STOP_WIZARD_SCREENSHOTS;
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');

async function visiblePanel(page,selector){
  const panel=page.locator(selector).first();
  // Completed-load recovery is behind the real load, stop and paperwork
  // disclosures. Open those controls in their normal outer-to-inner order.
  for(let attempt=0;attempt<4;attempt++){
    if(await panel.isVisible())return panel;
    const ancestors=await page.locator('details').filter({has:panel}).all();
    for(const parent of ancestors){
      if(!await parent.evaluate(node=>node.open))await parent.locator(':scope > summary').tap();
    }
    if(!ancestors.length){
      const load=page.locator('details').filter({has:page.locator('summary').filter({hasText:'FIX-100'})}).first();
      if(await load.count() && !await load.evaluate(node=>node.open))await load.locator(':scope > summary').tap();
      await page.waitForTimeout(100);
    }
  }
  await panel.waitFor();
  return panel;
}
async function phone(page){
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'The wizard fits a phone.');
}
async function shot(panel,name){
  if(!screenshotDir)return;
  await mkdir(screenshotDir,{recursive:true});
  await panel.screenshot({path:join(screenshotDir,name+'.png')});
}
async function photo(page,name,color){
  const encoded=await page.evaluate(color=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=30;
    const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,30,30);
    return canvas.toDataURL('image/png').split(',')[1];
  },color);
  return {name,mimeType:'image/png',buffer:Buffer.from(encoded,'base64')};
}
function savedFile(number,name,category,bytes=pixel){
  return {id:id(number),load_id:loadId,kind:category==='bol'?'bol':category==='pod'?'pod':'supporting',attachment_kind:category,
    file_name:name,mime_type:'image/png',byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
    created_at:now(),is_ready:true,operator_visible:true,chunk_count:1,storage_backend:'database'};
}

async function completedPickup(){
  const docs=[savedFile(101,'cargo-left.png','cargo'),savedFile(102,'cargo-right.png','cargo'),savedFile(103,'seal-photo.png','seal'),savedFile(104,'pickup-bol.png','seal')];
  // Give these independent originals distinct fixture digests.
  docs.forEach(doc=>{doc.sha256=createHash('sha256').update(doc.file_name).digest('hex');});
  const originals=docs.map(doc=>({id:doc.id,sha256:doc.sha256,byte_size:doc.byte_size}));
  const corrections=[],packets=[],mutations=[];
  let wholeLoadComplete=false;
  let mail={status:'ready',recipient,cc,loadNumber:'FIX-100',awaitBrokerOk:false,documentIds:[],sentParts:0};
  const fixture=await visit(browser,{width:375,height:812},{pickupTools:true,
    configureStops(stops){
      Object.assign(stops[0],{key:pickupKey,arrivedAt:now(),terminalWorkflow:true,terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},bolFiles:[]});
      Object.assign(stops[1],{key:deliveryKey,arrivedAt:now(),pods:[]});
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      const reply=async data=>{await route.fulfill({json:data});return true;};
      if(name==='rr_lease_loads' && req.method()==='GET')return reply([{id:loadId,operator_id:operatorId,load_number:'FIX-100',broker_name:'Fixture brokerage',load_type:'FREIGHT',status:wholeLoadComplete?'delivered':'assigned',billing_channel:'FIRSTLINE_FACTORED',broker_rules:{brokerEmail:recipient},pickup_address:'100 Fixture Way, Chicago, IL',delivery_address:'200 Fixture Way, Madison, WI',steps:[],actual_delivery_date:wholeLoadComplete?now().slice(0,10):null}]);
      if(name==='rr_lease_documents' && req.method()==='GET')return reply(docs);
      if(name==='rr_lease_download_chunk')return reply(pixel.toString('base64'));
      if(name==='rr_driver_stop_mail_receipts')return reply(mail.status==='accepted'?[{stopKey:pickupKey,documentId:id(104),kind:'bol',status:'accepted',at:now()}]:[]);
      if(name==='rr_pickup_attachments')return reply(docs);
      if(name==='rr_pickup_mail_status')return reply(mail);
      if(name==='rr_pickup_attachment_reclassify'){
        const body=req.postDataJSON();corrections.push(body);
        assert.deepEqual(body,{p_load_id:loadId,p_stop_key:pickupKey,p_document_id:id(104),p_kind:'bol',p_expected_kind:'seal'});
        Object.assign(docs[3],{kind:'bol',attachment_kind:'bol'});
        stops[0].bolFiles=[{id:id(104),name:docs[3].file_name,original:true,attachedAt:docs[3].created_at}];
        return reply(docs[3]);
      }
      if(name==='rr-pickup-packet'){
        const body=req.postDataJSON();packets.push(body);
        assert.equal(packets.length,1,'The reviewed pickup packet is submitted once.');
        assert.deepEqual(body,{loadId,stopKey:pickupKey,loadNumber:'FIX-100',awaitBrokerOk:false,recipient,cc,documentIds:[id(104),id(101),id(102),id(103)]});
        mail={...mail,status:'accepted',source:'app',documentIds:body.documentIds,count:4,parts:1,sentParts:1,sentAt:now()};
        return reply(mail);
      }
      if(name==='rr_driver_terminal_step' || name==='rr_pickup_attachment_file' || url.origin===origin && url.pathname.startsWith('/api/') && req.method()!=='GET'){
        mutations.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      return false;
    },
  });
  const {page,context,stops}=fixture;
  try{
    const completionTime=now();
    stops.forEach(stop=>{stop.doneAt=completionTime;});
    wholeLoadComplete=true;
    await page.reload();
    let panel=await visiblePanel(page,'[data-pickup-wizard]');
    await panel.getByText('Files / email incomplete',{exact:true}).waitFor();
    await button(panel,'Review pickup files & email').tap();
    await panel.getByText(/BOL missing/).waitFor();
    assert.equal(await panel.locator('[data-pickup-saved="bol"]').count(),0);
    assert.equal(await panel.locator('[data-pickup-saved]').count(),4);
    await panel.getByLabel('File type for pickup-bol.png',{exact:true}).selectOption('bol');
    await panel.locator('[data-pickup-saved="bol"]').waitFor();
    assert.equal(corrections.length,1);
    assert.deepEqual(docs.map(({id,sha256,byte_size})=>({id,sha256,byte_size})),originals,'Correction preserves every original ID, digest and byte count.');
    assert.deepEqual(packets,[]);
    // Reload the entire completed load, not merely a done stop in an active trip.
    await page.reload();
    panel=await visiblePanel(page,'[data-pickup-wizard]');
    await button(panel,'Review pickup files & email').tap();
    await panel.locator('[data-pickup-saved="bol"]').waitFor();
    await button(panel,'Review pickup').tap();
    await panel.locator('nav button[aria-current="step"]').filter({hasText:'Review'}).waitFor();
    assert.deepEqual(packets,[],'Review never submits an email.');
    assert.equal(await panel.getByRole('navigation').getByRole('button').count(),4);
    await phone(page);await shot(panel,'pickup-corrected-review-phone');
    await button(panel,'Continue to finish').tap();
    await button(panel,'Send documents & finish pickup').tap();
    await panel.getByText(/Email accepted for sending/).first().waitFor();
    assert.equal(packets.length,1);assert.deepEqual(mutations,[]);
    assert.ok(stops.every(stop=>stop.doneAt===completionTime),'Reviewing completed paperwork never changes stop times.');
    fixture.check();
  }catch(error){console.error('completed pickup fixture',await page.locator('body').innerText());throw error;}
  finally{await context.close();}
}

async function deliveryRecovery({uncertain=false}={}){
  const docs=[],bytes=new Map(),reservations=new Map(),commits=[],mailPosts=[],completions=[];
  let missedUpload=false,mailStatus='ready',failedCompletion=false;
  const fixture=await visit(browser,{width:375,height:812},{pickupTools:true,
    configureStops(stops){
      Object.assign(stops[0],{doneAt:now(),bolFiles:[]});
      Object.assign(stops[1],{key:deliveryKey,arrivedAt:now(),terminalWorkflow:true,terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},pods:[]});
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      const reply=async(data,status=200)=>{await route.fulfill({json:data,status});return true;};
      if(name==='rr_lease_documents' && req.method()==='GET')return reply(docs);
      if(name==='rr_lease_download_chunk')return reply(bytes.get(req.postDataJSON().p_document_id)?.toString('base64')||'');
      if(name==='rr_driver_stop_mail_receipts')return reply(mailStatus==='accepted'?[{stopKey:deliveryKey,documentId:docs[0]?.id,kind:'pod',status:'accepted',at:now()}]:[]);
      if(url.origin===origin && url.pathname==='/api/operator/pod/save-assigned'){
        const headers=req.headers();
        const payload=req.postDataBuffer();
        assert.ok(payload?.length);
        assert.equal(headers['x-stop-key'],deliveryKey);
        const body={loadId:headers['x-load-id'],fileName:decodeURIComponent(headers['x-file-name']),requestId:headers['x-request-id']};
        assert.equal(body.loadId,loadId);assert.ok(body.requestId);
        let row=reservations.get(body.requestId);
        if(row)assert.deepEqual(row.body,body,'A failed upload keeps its original request and metadata.');
        else{row={body,documentId:id(300+reservations.size)};reservations.set(body.requestId,row);}
        commits.push({requestId:body.requestId,hash:createHash('sha256').update(payload).digest('hex')});
        if(row.body.fileName==='second-POD.png' && !missedUpload){missedUpload=true;return reply({error:'pod_save_failed'},503);}
        if(!docs.some(doc=>doc.id===row.documentId)){
          const doc={...savedFile(Number(row.documentId.slice(-12)),row.body.fileName,'pod',payload),id:row.documentId};docs.push(doc);bytes.set(doc.id,payload);
          stops[1].pods.push({id:doc.id,name:doc.file_name,original:true,rejected:false,attachedAt:doc.created_at});
        }
        return reply({documentId:row.documentId,loadId,stopKey:deliveryKey,review_status:'PENDING',orphan:false});
      }
      if(name==='rr-arrival-pod-mail'){
        const {statusOnly,...body}=req.postDataJSON();
        assert.equal(body.loadId,loadId);assert.equal(body.stopKey,deliveryKey);assert.equal(body.purpose,'delivery_review');assert.equal(body.recipient,recipient);
        assert.ok(body.documentIds.every(id=>docs.some(doc=>doc.id===id)),'Only acknowledged POD IDs are eligible for mail.');
        if(statusOnly)return reply({status:mailStatus,recipient});
        assert.deepEqual(body.documentIds,[docs[0].id],'The excluded second page stays outside this exact reviewed submission.');
        mailPosts.push(body);
        if(mailPosts.length===1)mailStatus=uncertain?'review':'retry';
        else{assert.equal(uncertain,false,'Uncertain mail cannot be submitted twice.');assert.equal(mailPosts.length,2);mailStatus='accepted';}
        return reply({status:mailStatus,recipient});
      }
      if(name==='rr_driver_terminal_step'){
        const body=req.postDataJSON();
        assert.deepEqual(body,{p_load_id:loadId,p_stop_key:deliveryKey,p_action:'complete'});
        assert.equal(mailStatus,'accepted');completions.push(body);
        if(!uncertain && !failedCompletion){failedCompletion=true;return reply({message:'Fixture completion could not be confirmed.'},503);}
        stops[1].doneAt ||= now();return reply(stops[1]);
      }
      return false;
    },
  });
  const {page,context,stops}=fixture;
  async function waitForCompletion(){
    const end=Date.now()+8000;
    while(!stops[1].doneAt && Date.now()<end)await new Promise(resolve=>setTimeout(resolve,25));
    assert.ok(stops[1].doneAt,'Finish waits for durable recovery checks and confirmed completion.');
  }
  async function finishScreen(){
    const panel=await visiblePanel(page,'[data-delivery-wizard]');
    if(await button(panel,'Review delivery files & email').count())await button(panel,'Review delivery files & email').tap();
    await button(panel,'Review delivery').tap();
    await button(panel,'Continue to finish').tap();
    return panel;
  }
  try{
    let panel=await visiblePanel(page,'[data-delivery-wizard]');
    await panel.getByLabel('Choose POD files',{exact:true}).setInputFiles([await photo(page,'first-POD.png','#05797f'),await photo(page,'second-POD.png','#ae5114')]);
    await button(panel,'Retry second-POD.png').waitFor();
    assert.equal(await button(panel,'Review delivery').isDisabled(),true,'A failed file blocks review and completion.');
    assert.equal(docs.length,1);assert.equal(commits.length,2);assert.deepEqual(mailPosts,[]);
    await button(panel,'Retry second-POD.png').tap();
    await panel.locator('[data-delivery-saved="pod"]').nth(1).waitFor();
    await button(panel,'Remove POD 2').tap();
    assert.equal(reservations.size,2,'Retry never creates another upload identity.');
    assert.equal(commits.length,3);assert.deepEqual(commits[1],commits[2],'Retry sends the same upload ID and exact bytes.');
    panel=await finishScreen();
    assert.equal(await panel.getByRole('navigation').getByRole('button').count(),4);
    assert.deepEqual(mailPosts,[],'Files and review never send broker email.');
    await button(panel,'Send POD & finish delivery').tap();
    await panel.getByText(uncertain?/Email submission needs review/:/Email was not submitted/).waitFor();
    assert.equal(stops[1].doneAt,null);assert.deepEqual(completions,[]);
    await phone(page);await shot(panel,uncertain?'delivery-uncertain-phone':'delivery-mail-retry-phone');
    await page.reload();
    panel=await finishScreen();
    assert.equal(await panel.getByRole('button',{name:'Send POD & finish delivery',disabled:false}).count(),uncertain?0:1);
    assert.equal(mailPosts.length,1,'Reload does not submit mail or broaden the reviewed file set.');
    assert.equal(commits.length,3,'Reload does not upload any saved file again.');
    if(uncertain){
      mailStatus='accepted';
      await button(panel,'Check email status').tap();
      await button(panel,'Finish delivery').tap();
      await waitForCompletion();
      assert.equal(mailPosts.length,1);
    }else{
      await button(panel,'Send POD & finish delivery').tap();
      await panel.getByRole('alert').filter({hasText:'Fixture completion could not be confirmed.'}).waitFor();
      assert.equal(mailPosts.length,2);assert.equal(completions.length,1);assert.equal(stops[1].doneAt,null);
      await shot(panel,'delivery-completion-retry-phone');
      await page.reload();
      panel=await finishScreen();
      await button(panel,'Finish delivery').tap();
      await waitForCompletion();
      assert.equal(mailPosts.length,2,'Only completion is retried after an accepted mail receipt.');
      assert.equal(completions.length,2);
    }
    assert.ok(stops[1].doneAt);assert.equal(commits.length,3);assert.equal(reservations.size,2);
    fixture.check();
  }catch(error){console.error('delivery fixture',{uncertain},await page.locator('body').innerText());throw error;}
  finally{await context.close();}
}

try{
  await completedPickup();
  await deliveryRecovery();
  await deliveryRecovery({uncertain:true});
  console.log('PASS — completed-load BOL category recovery with unchanged originals; matching four-step pickup/delivery; upload acknowledgement gates; exact upload retry IDs; reviewed selection across reload; no automatic email; failed/uncertain mail and completion retries without duplicate upload or accepted email.');
}finally{await browser.close();}
