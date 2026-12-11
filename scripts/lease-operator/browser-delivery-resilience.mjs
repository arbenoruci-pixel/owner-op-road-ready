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
async function waitFor(condition){
  const end=Date.now()+8000;
  while(!condition() && Date.now()<end)await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(condition(),'The confirmed server result arrives before the action completes.');
}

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
    assert.equal(await panel.getByRole('navigation').locator('[data-done]').count(),1,'Only verified stop handling is complete while POD saving is unfinished.');
    await page.reload();
    panel=await visiblePanel(page,'[data-delivery-wizard]');
    await panel.getByText('Saved on this phone. Resume this page to save it to the load.',{exact:false}).waitFor();
    assert.equal(commits.length,2,'Reopening preserves pending bytes without silently uploading.');
    assert.equal(docs.length,1,'The successful page remains saved while its failed neighbor is recovered.');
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
      await waitFor(()=>!!stops[1].doneAt);
      assert.equal(mailPosts.length,1);
    }else{
      await button(panel,'Send POD & finish delivery').tap();
      await panel.getByRole('alert').filter({hasText:'Fixture completion could not be confirmed.'}).waitFor();
      assert.equal(mailPosts.length,2);assert.equal(completions.length,1);assert.equal(stops[1].doneAt,null);
      await shot(panel,'delivery-completion-retry-phone');
      await page.reload();
      panel=await finishScreen();
      await button(panel,'Finish delivery').tap();
      await waitFor(()=>!!stops[1].doneAt);
      assert.equal(mailPosts.length,2,'Only completion is retried after an accepted mail receipt.');
      assert.equal(completions.length,2);
    }
    assert.ok(stops[1].doneAt);assert.equal(commits.length,3);assert.equal(reservations.size,2);
    fixture.check();
  }catch(error){console.error('delivery fixture',{uncertain},await page.locator('body').innerText());throw error;}
  finally{await context.close();}
}

async function scannerDraftBlocksFinish(){
  const doc=savedFile(401,'already-saved-POD.png','pod');
  let sends=0,completions=0;
  const fixture=await visit(browser,{width:375,height:812},{pickupTools:true,
    configureStops(stops){
      Object.assign(stops[0],{doneAt:now(),bolFiles:[]});
      Object.assign(stops[1],{key:deliveryKey,arrivedAt:now(),terminalWorkflow:true,terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},pods:[{id:doc.id,name:doc.file_name,original:true,rejected:false,attachedAt:now()}]});
    },
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_lease_documents' && req.method()==='GET'){await route.fulfill({json:[doc]});return true;}
      if(name==='rr_lease_download_chunk'){await route.fulfill({json:pixel.toString('base64')});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[{stopKey:deliveryKey,documentId:doc.id,kind:'pod',status:'accepted',at:now()}]});return true;}
      if(name==='rr-arrival-pod-mail'){
        if(!req.postDataJSON().statusOnly)sends++;
        await route.fulfill({json:{status:'accepted',recipient}});return true;
      }
      if(name==='rr_driver_terminal_step'){completions++;await route.abort();return true;}
      return false;
    },
  });
  const {page,context}=fixture;
  try{
    let panel=await visiblePanel(page,'[data-delivery-wizard]');
    await button(panel,'Review delivery').waitFor();
    await page.evaluate(async({userId,operatorId,loadId,stopKey,encoded})=>{
      const scope=JSON.stringify([userId,operatorId,loadId,stopKey,'delivery']);
      const blob=new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'});
      const value={pages:[],waiting:[{__stopDocumentBlob:true,blob,name:'pending-scan.png',type:'image/png',lastModified:Date.now()}],selected:0,failedIndex:null,replaceIndex:null,uploadBatch:null};
      await new Promise((resolve,reject)=>{
        const request=indexedDB.open('road-ready-stop-documents-v1',1);
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
          const db=request.result,tx=db.transaction('drafts','readwrite');
          tx.objectStore('drafts').put({scope,value,updatedAt:Date.now()});
          tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);
        };
      });
    },{userId:id(1),operatorId,loadId,stopKey:deliveryKey,encoded:pixel.toString('base64')});
    await page.reload();panel=await visiblePanel(page,'[data-delivery-wizard]');
    await button(panel,'Resume scanned POD').waitFor();
    assert.equal(await button(panel,'Review delivery').isDisabled(),true,'An unfinished scanner draft prevents advancing despite an already accepted POD.');
    assert.equal(await panel.getByRole('navigation').locator('[data-done]').count(),1,'Pending scanner pages keep Files incomplete.');
    assert.equal(sends,0);assert.equal(completions,0);fixture.check();
  }finally{await context.close();}
}

async function multipartDelivery({waiver=false}={}){
  const originals=new Map();
  const docs=(waiver?[501]:[501,502,503]).map(number=>{
    const bytes=Buffer.alloc(2*1024*1024);pixel.copy(bytes);bytes[bytes.length-1]=number%256;
    const doc=savedFile(number,'signed-'+number+'.png','pod',bytes);originals.set(doc.id,bytes);return doc;
  });
  const states=new Map(docs.map(doc=>[doc.id,'ready'])),sends=[],completions=[];
  const fixture=await visit(browser,{width:375,height:812},{pickupTools:true,
    configureStops(stops){
      Object.assign(stops[0],{doneAt:now(),bolFiles:[]});
      Object.assign(stops[1],{key:deliveryKey,arrivedAt:now(),terminalWorkflow:true,terminalRules:{sendDocument:!waiver,awaitBrokerOk:waiver},terminalProgress:{checkedInAt:now(),handledAt:now()},pods:docs.map(doc=>({id:doc.id,name:doc.file_name,original:true,rejected:false,attachedAt:now()}))});
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_lease_documents' && req.method()==='GET'){await route.fulfill({json:docs});return true;}
      if(name==='rr_lease_download_chunk'){await route.fulfill({json:originals.get(req.postDataJSON().p_document_id).toString('base64')});return true;}
      if(name==='rr_driver_stop_mail_receipts'){
        await route.fulfill({json:docs.filter(doc=>states.get(doc.id)==='accepted').map(doc=>({stopKey:deliveryKey,documentId:doc.id,kind:'pod',status:'accepted',at:now()}))});return true;
      }
      if(name==='rr-arrival-pod-mail'){
        const body=req.postDataJSON();
        assert.equal(body.purpose,'delivery_review');assert.equal(body.stopKey,deliveryKey);assert.equal(body.recipient,recipient);
        assert.equal(body.documentIds.length,1,'Each 2 MiB original fits its own immutable email group.');
        const documentId=body.documentIds[0];assert.ok(states.has(documentId));
        if(!body.statusOnly){
          assert.notEqual(states.get(documentId),'accepted','An accepted part is never resubmitted.');
          sends.push(documentId);
          states.set(documentId,documentId===docs[1].id && sends.filter(value=>value===documentId).length===1?'retry':'accepted');
        }
        await route.fulfill({json:{status:states.get(documentId),recipient}});return true;
      }
      if(name==='rr_driver_terminal_step'){
        const body=req.postDataJSON();
        if(body.p_action==='broker_ok'){
          assert.equal(waiver,true);stops[1].terminalProgress.brokerOkAt=now();await route.fulfill({json:stops[1]});return true;
        }
        assert.equal(body.p_action,'complete');
        if(waiver)assert.ok(stops[1].terminalProgress.brokerOkAt,'An email waiver preserves the required broker release.');
        else assert.ok([...states.values()].every(value=>value==='accepted'),'Every email group must be accepted before completion.');
        completions.push(body);stops[1].doneAt=now();await route.fulfill({json:stops[1]});return true;
      }
      return false;
    },
  });
  const {page,context,stops}=fixture;
  async function finishScreen(){
    const panel=await visiblePanel(page,'[data-delivery-wizard]');
    await button(panel,'Review delivery').tap();await button(panel,'Continue to finish').tap();return panel;
  }
  try{
    let panel=await finishScreen();
    if(waiver){
      await button(panel,'Finish without email').tap();
      await button(panel,'Continue to broker release').tap();
      await button(panel,'Broker gave OK').tap();
      await button(panel,'Yes, broker approved').tap();
      await waitFor(()=>!!stops[1].doneAt);
      assert.equal(sends.length,0);assert.equal(completions.length,1);fixture.check();return;
    }
    assert.equal(await button(panel,'Finish without email').count(),0,'A required broker email cannot be waived.');
    await panel.getByText('The saved documents are grouped into 3 emails. One action submits each group once.',{exact:true}).waitFor();
    await button(panel,'Send POD & finish delivery').tap();
    await panel.getByText('1 of 3 emails accepted. Continue with the remaining groups.',{exact:true}).waitFor();
    assert.deepEqual(sends,[docs[0].id,docs[1].id]);assert.equal(completions.length,0);
    await page.reload();panel=await finishScreen();
    await button(panel,'Send remaining & finish delivery').tap();
    await waitFor(()=>!!stops[1].doneAt);
    assert.deepEqual(sends,[docs[0].id,docs[1].id,docs[1].id,docs[2].id]);assert.equal(completions.length,1);
    fixture.check();
  }finally{await context.close();}
}

try{
  await deliveryRecovery();
  await deliveryRecovery({uncertain:true});
  await scannerDraftBlocksFinish();
  await multipartDelivery();
  await multipartDelivery({waiver:true});
  console.log('PASS — delivery phone-copy recovery across reload, same bytes/request IDs, verified steps, pending scanner Finish guard, exact review, multipart recovery, explicit optional email waiver with required broker release, email uncertainty and completion retry without duplicates.');
}finally{await browser.close();}
