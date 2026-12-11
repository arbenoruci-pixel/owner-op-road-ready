import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const modules=new Set(['pendingStopDocuments.js','operatorWorkflowStore.js']);
const server=createServer(async(req,res)=>{
  const name=req.url.split('/').at(-1);
  if(modules.has(name)){res.setHeader('Content-Type','application/javascript');res.end(await readFile(new URL('../../app/operator/'+name,import.meta.url)));return;}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Original retention isolation test</title>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
  const results=await page.evaluate(async()=>{
    const {createStopDocumentStore}=await import('/pendingStopDocuments.js');
    const {withWorkflowStorageLock}=await import('/operatorWorkflowStore.js');
    const check=(value,message)=>{if(!value)throw Error(message);};
    const day=86400000;let now=Date.parse('2026-12-11T18:00:00Z');
    const workspace={userId:'driver',operatorId:'operator'},scope=loadId=>({...workspace,loadId,stopKey:'delivery',purpose:'delivery'});
    const store=createStopDocumentStore({now:()=>now}),file=new File(['verified bytes'],'POD.pdf',{type:'application/pdf'});
    const original=(id,overrides={})=>({id,file,ready:true,queued:true,synced:true,sha256:'a'.repeat(64),serverDocument:{id:'server-'+id},
      createdAt:now-40*day,syncedAt:now-35*day,...overrides});
    await store.put(scope('closed'),original('old'));
    await store.put(scope('closed'),original('pending',{synced:false,serverDocument:undefined}));
    await store.put(scope('closed'),original('viewed'));
    await store.touch(scope('closed'),['viewed']);
    await store.put(scope('protected'),original('referenced'));
    await store.put(scope('draft'),original('scanner-copy'));
    await store.saveDraft(scope('draft'),{uploadBatch:{parts:[{id:'scanner-copy'}]}});
    const foreign={...scope('closed'),userId:'another-driver'};
    await store.put(foreign,original('foreign'));
    const result=await store.pruneConfirmed(workspace,{eligibleLoadIds:['closed','protected','draft'],protectedLoadIds:['protected'],maxFiles:0,maxBytes:0});
    check(result.removedFiles===1,'Only the old acknowledged unreferenced original is removed');
    const remaining=await store.list(scope('closed'));
    check(remaining.some(row=>row.id==='pending')&&remaining.some(row=>row.id==='viewed')&&!remaining.some(row=>row.id==='old'),'Pending bytes and active preview bytes survive pressure');
    check((await store.list(scope('protected')))[0].id==='referenced','Pending send/load dependency retains its exact original');
    check((await store.list(scope('draft')))[0].id==='scanner-copy','Saved scanner draft protects its whole load');
    check((await store.list(foreign))[0].id==='foreign','Different account original stays untouched');
    const results=['native IndexedDB pruning retains unfinished work, pending dependencies, active previews, scanner drafts and other accounts'];

    let release,entered=false;
    const held=withWorkflowStorageLock(workspace,()=>new Promise(resolve=>{release=resolve;}),{required:true});
    for(let attempt=0;attempt<100&&!release;attempt++)await new Promise(resolve=>setTimeout(resolve,1));
    check(!!release,'Browser storage maintenance lock is acquired');
    const queued=withWorkflowStorageLock(workspace,()=>{entered=true;});
    await new Promise(resolve=>setTimeout(resolve,15));check(!entered,'A new dependent command waits until original cleanup leaves its critical section');
    release();await held;await queued;check(entered,'The pending save resumes immediately after cleanup');
    results.push('browser-wide storage lock excludes new outbox work during acknowledged-file cleanup');
    return results;
  });
  assert.equal(results.length,2);for(const result of results)console.log('PASS — '+result);
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
