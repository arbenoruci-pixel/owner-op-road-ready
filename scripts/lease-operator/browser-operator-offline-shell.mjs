// Real service-worker/IndexedDB fixture. No production accounts, APIs or documents.
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const root = new URL('../../',import.meta.url);
const profile = await mkdtemp(join(tmpdir(),'operator-offline-shell-'));
let build = 'fixture-build-1', workerRevision = 1, failAsset = false, pageFailure = false, hangPage = false, networkLost = false;
let assetBarrier;
const requests = [];
const asset = kind => '/_next/static/chunks/fixture-'+build+'.'+kind;
const html = () => '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="'+asset('css')+'"></head><body><h1>MyLoad '+build+'</h1><script src="'+asset('js')+'"></script></body></html>';
const server = createServer(async(req,res) => {
  if (networkLost) {req.socket.destroy();return;}
  const url = new URL(req.url,'http://localhost');requests.push({url:req.url,method:req.method,authorization:req.headers.authorization,cookie:req.headers.cookie});
  if (url.pathname === '/operator-load-alerts-sw.js' || url.pathname === '/operator-offline-sw.js') {
    res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store','Service-Worker-Allowed':'/'});
    res.end('// fixture worker revision '+workerRevision+'\n'+await readFile(new URL('public'+url.pathname,root),'utf8'));return;
  }
  if (url.pathname === '/test/client.js' || url.pathname === '/test/loadAlerts.js') {
    res.writeHead(200,{'Content-Type':'application/javascript'});
    res.end(await readFile(new URL('app/operator/'+(url.pathname.endsWith('client.js')?'operatorOfflineShell.js':'loadAlerts.js'),root),'utf8'));return;
  }
  if (url.pathname === '/app-version.json') {res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({build}));return;}
  if (url.pathname.startsWith('/_next/static/')) {
    if (assetBarrier?.path === url.pathname) {assetBarrier.started();await assetBarrier.released;}
    const failed = failAsset && url.pathname === asset('css');
    res.writeHead(failed?503:200,{'Content-Type':url.pathname.endsWith('.css')?'text/css':'application/javascript','Cache-Control':'public,max-age=31536000,immutable'});
    res.end(failed?'Temporary fixture failure':url.pathname.endsWith('.css')?'body{background:#0a0d14;color:white}':'document.body.dataset.rendered='+JSON.stringify(build)+';');return;
  }
  if (url.pathname.startsWith('/api/')) {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({private:'never-cache-this-account-record'}));return;}
  if (url.pathname.startsWith('/operator')) {
    if (hangPage) return;
    res.writeHead(pageFailure?503:200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end(pageFailure?'Temporary server failure':html());return;
  }
  res.writeHead(404);res.end('Missing fixture');
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:'+server.address().port;
const launch = () => chromium.launchPersistentContext(profile,{headless:true,viewport:{width:390,height:844},serviceWorkers:'allow',
  executablePath:process.env.TEST_CHROMIUM_PATH || undefined});
let context;
async function message(page,type,requestedBuild=build,assets=[]) {
  return page.evaluate(async({type,build,assets}) => {
    const registration = await navigator.serviceWorker.getRegistration('/operator');
    return new Promise((resolve,reject) => {
      const channel = new MessageChannel(),timer = setTimeout(()=>reject(Error('Worker did not reply')),15000);
      channel.port1.onmessage = event => {clearTimeout(timer);channel.port1.close();resolve(event.data);};
      registration.active.postMessage({type,build,assets},[channel.port2]);
    });
  },{type,build:requestedBuild,assets});
}
async function messageBatch(page,jobs) {
  return page.evaluate(async jobs=>{
    const registration=await navigator.serviceWorker.getRegistration('/operator');
    const pending=jobs.map(job=>new Promise((resolve,reject)=>{
      const channel=new MessageChannel(),timer=setTimeout(()=>reject(Error('Queued worker did not reply')),20000);
      channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(event.data);};
      registration.active.postMessage({type:'RR_OPERATOR_PREPARE_OFFLINE',...job},[channel.port2]);
    }));
    window.__offlineBatchQueued=true;
    return Promise.all(pending);
  },jobs);
}
try {
  context = await launch();let page = await context.newPage();
  await page.goto(origin+'/operator');
  await page.evaluate(async() => {const {registerOperatorWorker} = await import('/test/loadAlerts.js');await registerOperatorWorker();});
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await context.setOffline(true);
  let response = await page.reload();
  assert.equal(response.status(),503);
  assert.equal(await page.getByRole('heading').innerText(),'Connect once to open My Loads');
  console.log('Unprepared offline launch gives a reconnect page.');

  await context.setOffline(false);await page.goto(origin+'/operator');
  const permission = await page.evaluate(()=>Notification.permission);
  await page.evaluate(async build => {
    window.__permissionRequests=0;
    Notification.requestPermission=async()=>{window.__permissionRequests++;throw Error('Offline setup must not request notifications.');};
    const {watchOperatorOfflineShell} = await import('/test/client.js');
    window.__offlineStates=[];
    window.__offlineWatcher=watchOperatorOfflineShell({build,onStatus:state=>window.__offlineStates.push(state)});
  },build);
  await page.waitForFunction(()=>window.__offlineStates.some(state=>state.ready),{timeout:30000});
  assert.equal(await page.evaluate(()=>Notification.permission),permission);
  assert.equal(await page.evaluate(()=>window.__permissionRequests),0,'Saving the shell never prompts for push permission.');
  let status = await message(page,'RR_OPERATOR_OFFLINE_STATUS');assert.equal(status.ready,true);
  const count = requests.length;
  await page.evaluate(()=>window.__offlineWatcher.refresh());
  assert.equal(requests.length,count,'An unchanged prepared shell does not fetch again.');
  await page.evaluate(()=>fetch('/api/operator/private-example',{headers:{Authorization:'Bearer fixture-secret'}}).then(r=>r.json()));
  await page.evaluate(async()=>{await caches.open('legacy-fixture');for(const key of await caches.keys())await caches.delete(key);});
  await context.setOffline(true);response = await page.reload();
  assert.equal(response.status(),200);assert.equal(response.headers()['x-myload-offline'],'1');
  await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-1');
  console.log('Prepared page and hashed assets reload offline after the legacy CacheStorage purge.');

  await context.close();networkLost=true;context = await launch();await context.setOffline(true);page = await context.newPage();
  response = await page.goto(origin+'/operator');
  assert.equal(response.headers()['x-myload-offline'],'1');
  await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-1');
  assert.equal((await message(page,'RR_OPERATOR_OFFLINE_STATUS')).ready,true);
  await assert.rejects(()=>page.evaluate(()=>fetch('/api/operator/private-example').then(r=>r.text())));
  const callback = await context.newPage();
  await assert.rejects(()=>callback.goto(origin+'/operator/confirm?code=private-signin-token'));
  await callback.close();
  console.log('Cold browser restart opens saved app; private APIs and sign-in callbacks remain network-only.');

  networkLost=false;await context.setOffline(false);build='fixture-build-2';failAsset=true;await page.goto(origin+'/operator');
  let prep = await message(page,'RR_OPERATOR_PREPARE_OFFLINE');assert.equal(prep.ok,false);
  assert.equal((await message(page,'RR_OPERATOR_OFFLINE_STATUS')).ready,false);
  await context.setOffline(true);await page.reload();await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-1');
  console.log('A failed new asset preserves the previous complete app shell.');

  await context.setOffline(false);failAsset=false;await page.goto(origin+'/operator');
  prep = await message(page,'RR_OPERATOR_PREPARE_OFFLINE');assert.equal(prep.ready,true);
  pageFailure=true;response = await page.reload();assert.equal(response.headers()['x-myload-offline'],'1');
  await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-2');
  pageFailure=false;hangPage=true;const started=Date.now();response = await page.reload();
  assert.equal(response.headers()['x-myload-offline'],'1');assert.ok(Date.now()-started<4000,'A stalled network uses the saved shell promptly.');hangPage=false;
  await context.setOffline(true);await page.reload();await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-2');
  console.log('New complete chunks replace the shell; transient and stalled server responses recover promptly.');

  await context.setOffline(false);await page.goto(origin+'/operator');
  await page.evaluate(()=>{window.__unsavedFixture='keep';});workerRevision++;
  await page.evaluate(async()=>{const registration=await navigator.serviceWorker.getRegistration('/operator');await registration.update();
    const worker=registration.installing||registration.waiting;if(worker&&worker.state!=='activated')await new Promise(resolve=>worker.addEventListener('statechange',()=>{if(worker.state==='activated')resolve();}));});
  assert.equal(await page.evaluate(()=>window.__unsavedFixture),'keep','Worker activation never reloads an active page.');
  await context.setOffline(true);await page.reload();await page.waitForFunction(()=>document.body.dataset.rendered==='fixture-build-2');
  const keys=await page.evaluate(async()=>{
    const request=indexedDB.open('rr-operator-public-shell-v1',1);
    const db=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    const tx=db.transaction('entries'),get=tx.objectStore('entries').getAllKeys();
    const keys=await new Promise((resolve,reject)=>{get.onsuccess=()=>resolve(get.result);get.onerror=()=>reject(get.error);});db.close();return keys;
  });
  assert.ok(keys.every(key=>key.startsWith('shell:')||key.startsWith(origin+'/_next/static/')));
  assert.ok(keys.every(key=>!key.includes('?')&&!key.includes('private')&&!key.includes('/api/')));
  assert.ok(requests.filter(req=>req.url==='/operator').some(req=>!req.cookie&&!req.authorization),'Public preparation uses no account credentials.');
  console.log('Worker update preserves the active page and saved bundle; cache contains only public shell and static assets.');

  await context.setOffline(false);await page.goto(origin+'/operator');
  const extra=name=>origin+'/_next/static/chunks/fixture-extra-'+name+'.js';
  let startAsset,releaseAsset;
  const assetStarted=new Promise(resolve=>{startAsset=resolve;});
  assetBarrier={path:new URL(extra('a')).pathname,started:startAsset,released:new Promise(resolve=>{releaseAsset=resolve;})};
  const first=message(page,'RR_OPERATOR_PREPARE_OFFLINE',build,[extra('a')]);
  await assetStarted;
  const previousBuild=build;build='fixture-build-3';
  const queued=messageBatch(page,[
    {build:previousBuild,assets:[extra('b')]},
    {build:previousBuild,assets:[extra('c')]},
    {build,assets:[]},
    {build:previousBuild,assets:[extra('stale')]},
    {build,assets:[extra('d')]},
  ]);
  await page.waitForFunction(()=>window.__offlineBatchQueued);
  releaseAsset();assetBarrier=null;
  const initial=await first,results=await queued;
  assert.equal(initial.ready,true);
  assert.deepEqual(results.map(result=>result.ok),[true,true,true,false,true]);
  assert.equal((await message(page,'RR_OPERATOR_OFFLINE_STATUS')).ready,true);
  const previous=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const opening=indexedDB.open('rr-operator-public-shell-v1');opening.onerror=()=>reject(opening.error);
    opening.onsuccess=()=>{const db=opening.result,tx=db.transaction('meta'),request=tx.objectStore('meta').get('previous');
      request.onsuccess=()=>resolve(request.result);tx.oncomplete=()=>db.close();};
  }));
  assert.equal(previous.build,previousBuild);
  for(const name of ['a','b','c'])assert.ok(previous.assets.includes(extra(name)),'Overlapping tab assets remain in the complete previous bundle: '+name);
  console.log('Overlapping extras and builds serialize; stale tabs cannot downgrade current, and a rejected job does not block the next one.');

  await page.evaluate(path=>new Promise((resolve,reject)=>{
    const opening=indexedDB.open('rr-operator-public-shell-v1');opening.onerror=()=>reject(opening.error);
    opening.onsuccess=()=>{const db=opening.result,tx=db.transaction('entries','readwrite');tx.objectStore('entries').delete(path);
      tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};
  }),origin+asset('js'));
  await context.setOffline(true);response=await page.reload();
  assert.equal(response.status(),503);assert.equal(response.headers()['x-myload-offline'],'unprepared');
  await page.getByRole('heading',{name:'Connect once to open My Loads',exact:true}).waitFor();
  console.log('A missing required chunk gives the reconnect page instead of opening a broken cached app.');
} finally {
  await context?.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true});
}
