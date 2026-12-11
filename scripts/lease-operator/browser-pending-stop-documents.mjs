import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const {chromium}=process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href) : await import('playwright');
const source=await fs.readFile(new URL('../../app/operator/pendingStopDocuments.js',import.meta.url),'utf8');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:['--no-sandbox']});
const context=await browser.newContext();
const origin='https://myload-recovery.example.test';
await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin)throw Error('Unexpected external request: '+url.origin);
  return route.fulfill(url.pathname==='/pending.js'?{contentType:'text/javascript',body:source}:{contentType:'text/html',body:'<!doctype html><title>MyLoad recovery test</title>'});
});
async function open(){const p=await context.newPage();await p.goto(origin);await p.evaluate(async()=>{window.pending=await import('/pending.js');window.scope={userId:'driver-1',operatorId:'operator-1',loadId:'load-1',stopKey:'pickup-1',purpose:'pickup'};});return p;}
const checks=[];
try {
  let page=await open();
  await page.evaluate(async()=>{
    const file=new File(['all five original pages'],'BOL-original.pdf',{type:'application/pdf',lastModified:123});
    await pending.stopDocumentStore.put(scope,{id:'source-request',file,category:'bol',ready:false,createdAt:100});
  });
  await page.close();page=await open();
  assert.deepEqual(await page.evaluate(async()=>{const rows=await pending.stopDocumentStore.list(scope);return rows.map(row=>({id:row.id,name:row.file.name,type:row.file.type,modified:row.file.lastModified,ready:row.ready,durable:row.durable,text:null}));}),[
    {id:'source-request',name:'BOL-original.pdf',type:'application/pdf',modified:123,ready:false,durable:true,text:null},
  ]);
  checks.push('raw source and File metadata survive closing and reopening the app');
  assert.equal(await page.evaluate(async()=> (await pending.stopDocumentStore.list({...scope,userId:'driver-2'})).length),0);
  assert.equal(await page.evaluate(async()=> (await pending.stopDocumentStore.list({...scope,stopKey:'delivery-1'})).length),0);
  checks.push('other accounts and stops cannot read the recovered document');
  await page.evaluate(async()=>{
    await pending.stopDocumentStore.replace(scope,'source-request',Array.from({length:5},(_,i)=>({id:'page-'+(i+1),file:new File(['original-page-'+(i+1)],'page-'+(i+1)+'.jpg',{type:'image/jpeg'}),category:'bol',ready:true,createdAt:100+i})));
    // Two pages received verified server acknowledgements before the interruption.
    await pending.stopDocumentStore.remove(scope,'page-1');await pending.stopDocumentStore.remove(scope,'page-2');
  });
  await page.close();page=await open();
  assert.deepEqual(await page.evaluate(async()=>Promise.all((await pending.stopDocumentStore.list(scope)).map(async row=>[row.id,row.file.name,await row.file.text(),row.ready]))),[
    ['page-3','page-3.jpg','original-page-3',true],['page-4','page-4.jpg','original-page-4',true],['page-5','page-5.jpg','original-page-5',true],
  ]);
  checks.push('partial success restores only unfinished pages with identical request IDs and bytes');
  await page.evaluate(async()=>{
    const original=IDBObjectStore.prototype.put;let count=0;
    IDBObjectStore.prototype.put=function(...args){if(this.name==='pending' && ++count===2)throw new DOMException('Storage is full','QuotaExceededError');return original.apply(this,args);};
    try {
      await pending.stopDocumentStore.replace(scope,'page-3',[{id:'split-a',file:new File(['a'],'a.jpg'),category:'bol',ready:true},{id:'split-b',file:new File(['b'],'b.jpg'),category:'bol',ready:true}]);
      throw Error('Expected storage failure');
    } catch(error){if(!error.message.includes('could not save a recovery copy'))throw error;}
    finally{IDBObjectStore.prototype.put=original;}
  });
  assert.deepEqual(await page.evaluate(async()=> (await pending.stopDocumentStore.list(scope)).map(row=>row.id)),['page-3','page-4','page-5']);
  checks.push('failed split transaction keeps the intact source and never exposes a partial replacement');
  await page.evaluate(async()=>{
    const row=(await pending.stopDocumentStore.list(scope))[0];await pending.stopDocumentStore.put(scope,{...row,deferred:true});
    await pending.stopDocumentStore.saveDraft(scope,{pages:[{original:new File(['original'],'capture.jpg',{type:'image/jpeg',lastModified:456}),preview:new File(['cropped'],'crop.jpg',{type:'image/jpeg'}),corners:[[0,0],[1,0],[1,1],[0,1]],rotation:90}],waiting:[new File(['second'],'second.jpg',{type:'image/jpeg'})],index:0});
  });
  await page.close();page=await open();
  assert.equal(await page.evaluate(async()=> (await pending.stopDocumentStore.list(scope))[0].deferred),true);
  assert.deepEqual(await page.evaluate(async()=>{const draft=await pending.stopDocumentStore.readDraft(scope);return {original:await draft.pages[0].original.text(),name:draft.pages[0].original.name,modified:draft.pages[0].original.lastModified,preview:await draft.pages[0].preview.text(),waiting:await draft.waiting[0].text(),rotation:draft.pages[0].rotation};}),{original:'original',name:'capture.jpg',modified:456,preview:'cropped',waiting:'second',rotation:90});
  checks.push('explicitly excluded uploads and editable scanner originals remain recoverable');
  await page.evaluate(async()=>{
    const a=pending.stopDocumentStore.saveDraft(scope,{pages:['old']});
    const b=pending.stopDocumentStore.saveDraft(scope,{pages:['new']});
    const c=pending.stopDocumentStore.removeDraft(scope);
    await Promise.all([a,b,c]);
  });
  assert.equal(await page.evaluate(()=>pending.stopDocumentStore.readDraft(scope)),null);
  assert.equal(await page.evaluate(async()=> (await pending.stopDocumentStore.list(scope)).length),3);
  checks.push('acknowledged draft removal wins over earlier saves without removing pending uploads');
  await page.evaluate(async()=>{
    const file=new File(['scanner PDF'],'scan.pdf',{type:'application/pdf'});
    await pending.stopDocumentStore.put(scope,{id:'scan-part',file,category:'bol',ready:true});
    await pending.stopDocumentStore.saveDraft(scope,{pages:[],uploadBatch:{parts:[{id:'scan-part',file,count:2}]}});
    await pending.stopDocumentStore.discardDraft(scope);
  });
  assert.equal(await page.evaluate(()=>pending.stopDocumentStore.readDraft(scope)),null);
  assert.deepEqual(await page.evaluate(async()=> (await pending.stopDocumentStore.list(scope)).map(row=>row.id)),['page-3','page-4','page-5']);
  checks.push('explicit scan discard removes only its unfinished PDF parts and preserves other phone files');
  await page.evaluate(async()=>{
    const file=new File(['durable reviewed scan'],'reviewed-scan.pdf',{type:'application/pdf',lastModified:789});
    const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
    const sha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    await pending.stopDocumentStore.put(scope,{id:'queued-original',file,originalFile:new File(['uncropped camera original'],'camera.jpg',{type:'image/jpeg'}),category:'bol',ready:true,queued:true,sha256});
    await pending.stopDocumentStore.saveDraft(scope,{pages:[],uploadBatch:{parts:[{id:'queued-original',file,count:1}]}});
    await pending.stopDocumentStore.discardDraft(scope);
  });
  await page.close();page=await open();
  assert.deepEqual(await page.evaluate(async()=>{
    const row=(await pending.stopDocumentStore.list(scope)).find(row=>row.id==='queued-original');
    return {id:row.id,ready:row.ready,queued:row.queued,durable:row.durable,name:row.file.name,modified:row.file.lastModified,
      contents:await row.file.text(),camera:await row.originalFile.text(),pending:pending.stopDocumentRecovery([row]).hasPending};
  }),{id:'queued-original',ready:true,queued:true,durable:true,name:'reviewed-scan.pdf',modified:789,contents:'durable reviewed scan',camera:'uncropped camera original',pending:false});
  checks.push('queued originals and camera sources survive cold reopen and remain ready for the ordinary offline review');
  checks.push('discarding a scanner draft cannot delete originals already committed to the durable workflow');
  console.log(JSON.stringify({passed:checks.length,checks},null,2));
} finally {await context.close();await browser.close();}
