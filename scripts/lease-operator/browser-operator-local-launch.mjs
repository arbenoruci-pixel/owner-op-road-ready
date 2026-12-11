// Actual production /operator bundle, synthetic data and a real persistent browser.
// Start a local compiled RoadReady server and set TEST_OPERATOR_ORIGIN before running.
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {createServer,request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const upstream = new URL(process.env.TEST_OPERATOR_ORIGIN || 'http://127.0.0.1:3000');
assert.ok(['127.0.0.1','localhost'].includes(upstream.hostname), 'Use a local compiled RoadReady server.');
assert.equal(upstream.protocol,'http:');
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const viewport = {width:390,height:844};
const profile = await mkdtemp(join(tmpdir(),'operator-local-launch-'));
const emptyProfile = await mkdtemp(join(tmpdir(),'operator-local-empty-'));
const proxySockets = new Set();
let networkLost = false;

// A cold service worker can attach after Playwright's offline command. Severing
// the local network as well proves that no reopened worker reaches the server.
const proxy = createServer((incoming,outgoing) => {
  if (networkLost) {incoming.socket.destroy();return;}
  const url = new URL(incoming.url,upstream);
  const forwarded = request(url,{method:incoming.method,headers:{...incoming.headers,host:upstream.host}},response => {
    outgoing.writeHead(response.statusCode,response.headers);response.pipe(outgoing);
  });
  forwarded.on('error',() => {if (!outgoing.headersSent) outgoing.writeHead(502);outgoing.end();});
  incoming.on('aborted',() => forwarded.destroy());
  incoming.pipe(forwarded);
});
proxy.on('connection',socket => {proxySockets.add(socket);socket.on('close',() => proxySockets.delete(socket));});
await new Promise(resolve => proxy.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:'+proxy.address().port;
process.env.TEST_OPERATOR_ORIGIN = origin;
const {visit} = await import('./browser-arrival-email.mjs');
const operatorId = '00000000-0000-4000-8000-000000000002';
const loadId = '00000000-0000-4000-8000-000000000003';
const settlement = {
  settlement_id:'00000000-0000-4000-8000-000000000071',operator_id:operatorId,
  week_start:'2026-12-07',status:'issued',load_count:1,gross_cents:'100000',
  invoice_gross_cents:'100000',fee_eligible_gross_cents:'100000',lumper_reimbursement_cents:'0',
  credit_cents:'0',estimated_net_cents:'75000',verified_net_cents:'75000',net_cents:'75000',
  negative_balance_cents:'0',carrier_share_cents:'25000',carrier_deduction_cents:'0',operator_paid_cents:'0',
};
const walletDoc = {
  id:'00000000-0000-4000-8000-000000000072',operator_id:operatorId,slot_key:'registration.fixture',
  category:'registration',title:'Fixture truck registration',file_name:'fixture-registration.pdf',
  mime_type:'application/pdf',byte_size:35,sha256:'0'.repeat(64),chunk_count:1,
  is_ready:true,is_current:true,revision:1,issued_on:'2026-12-01',expires_on:'2027-12-01',
};
const maintenance = {
  id:'00000000-0000-4000-8000-000000000073',operator_id:operatorId,recorded_date:'2026-12-09',
  summary:'Fixture oil change',vendor:'Fixture service',amount_cents:12500,total_cents:12500,
  service_type:'oil_change',status:'posted',items:[],
};
const launch = directory => chromium.launchPersistentContext(directory,{
  headless:true,executablePath:process.env.TEST_CHROMIUM_PATH || undefined,
  viewport,isMobile:true,hasTouch:true,serviceWorkers:'allow',
});

async function waitSnapshots(page,kinds) {
  const deadline=Date.now()+20000;
  while (Date.now()<deadline) {
    const ready=await page.evaluate(async kinds => {
      const names = await indexedDB.databases();
      if (!names.some(database => database.name === 'road-ready-operator-offline-v1')) return false;
      const rows = await new Promise((resolve,reject) => {
        const opening = indexedDB.open('road-ready-operator-offline-v1');
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const db=opening.result,tx=db.transaction('records'),read=tx.objectStore('records').getAll();
          read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);tx.oncomplete=()=>db.close();
        };
      });
      return rows.some(row=>row.type==='membership') && kinds.every(kind=>rows.some(row=>row.type==='snapshot'&&row.kind===kind));
    },kinds);
    if (ready) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail('App did not durably save snapshots: '+kinds.join(', '));
}

async function savedRecordMetadata(page) {
  return page.evaluate(()=>new Promise(resolve=>{
    const opening=indexedDB.open('road-ready-operator-offline-v1');
    opening.onsuccess=()=>{const db=opening.result,tx=db.transaction('records'),request=tx.objectStore('records').getAll();
      request.onsuccess=()=>resolve({marker:localStorage.getItem('rr:operator-offline:account:00000000-0000-4000-8000-000000000001'),
        rows:request.result.map(({key,kind,type,userId,operatorId,epoch,savedAt})=>({key,kind,type,userId,operatorId,epoch,savedAt}))});tx.oncomplete=()=>db.close();};
  }));
}

async function isolateOfflineContext(context) {
  await context.routeWebSocket('**/*',socket=>socket.close());
  await context.route('**/*',route => {
    const req=route.request(),url=new URL(req.url());
    if (url.origin===origin && req.method()==='GET' && !url.pathname.startsWith('/api/')) return route.continue();
    return route.abort('internetdisconnected');
  });
  await context.setOffline(true);
}

let context,emptyContext,lastPage;
try {
  context = await launch(profile);
  const fixture = await visit(null,viewport,{context,serviceWorkers:'allow',seedSessionOnce:true,
    intercept:async({req,url,route})=>{
      if (!url.hostname.endsWith('.supabase.co')) return false;
      const name=url.pathname.split('/').pop();
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'unavailable',reason:'Confirm loading first.',recipient:'assigned@example.test',cc:'driver@example.test',loadNumber:'FIX-100'}});return true;}
      if(['v_driver_ledger_entries','rr_lease_cost_reviews','rr_lease_owner_expenses'].includes(name)){await route.fulfill({json:[]});return true;}
      if (name==='rr_lease_settlement_totals') {await route.fulfill({json:[settlement]});return true;}
      if (name==='rr_lease_wallet_documents') {
        const category=url.searchParams.get('category');
        await route.fulfill({json:category?.startsWith('eq.')?[]:[walletDoc]});return true;
      }
      if (name==='rr_lease_maintenance_receipt_history') {await route.fulfill({json:[maintenance]});return true;}
      if (['rr_lease_settlements','rr_lease_adjustments','rr_lease_wallet_requirements','rr_lease_driver_weekly_cost_rates'].includes(name)) {
        await route.fulfill({json:[]});return true;
      }
      if (name==='rr_lease_loads'&&url.searchParams.get('select')==='id,actual_delivery_date') {
        await route.fulfill({json:[]});return true;
      }
      assert.ok(!/stop_done|stop_arrive|arrival.*mail|commit-upload|save-assigned|send/i.test(name),'Offline preparation must not send or change records: '+req.method()+' '+name);
      return false;
    },
  });
  let page=fixture.page;lastPage=page;
  await waitSnapshots(page,['loads','route:'+loadId]);
  const tabs=page.getByRole('navigation',{name:'Operator tabs'});
  assert.deepEqual(await tabs.getByRole('button').allTextContents(),['LOAD','PAY','DOCS','TRUCK']);
  await tabs.getByRole('button',{name:'PAY',exact:true}).click();
  await waitSnapshots(page,['pay']);
  await tabs.getByRole('button',{name:'DOCS',exact:true}).click();
  await waitSnapshots(page,['wallet']);
  await tabs.getByRole('button',{name:'TRUCK',exact:true}).click();
  await waitSnapshots(page,['truck']);
  await tabs.getByRole('button',{name:'LOAD',exact:true}).click();
  await page.locator('summary[aria-label="Profile"]').click();
  await page.getByText('App ready on this phone',{exact:true}).waitFor({timeout:60000});
  await page.locator('summary[aria-label="Profile"]').click();
  await waitSnapshots(page,['loads','route:'+loadId,'pay','wallet','truck']);
  const savedBefore=await savedRecordMetadata(page);
  fixture.check();
  assert.deepEqual(fixture.completions,[]);assert.equal(fixture.arrivals(),0);
  assert.deepEqual(fixture.bolRequests,[]);assert.deepEqual(fixture.podMailRequests,[]);
  const before=await page.evaluate(()=>({session:!!localStorage.getItem('road-ready-leased-operator-v1'),controlled:!!navigator.serviceWorker.controller}));
  assert.deepEqual(before,{session:true,controlled:true});
  console.log('PASS — Normal four-tab app saves verified membership, load/route, tab data and code for a cold launch.');

  await context.close();context=null;
  networkLost=true;for (const socket of proxySockets) socket.destroy();
  context=await launch(profile);await isolateOfflineContext(context);
  page=await context.newPage();lastPage=page;page.setDefaultTimeout(10000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const response=await page.goto(origin+'/operator',{waitUntil:'domcontentloaded',timeout:30000});
  assert.equal(response.status(),200);assert.equal(response.headers()['x-myload-offline'],'1');
  const saved=page.locator('[data-driver-portal]');await saved.waitFor({timeout:20000});
  assert.equal(await page.locator('[data-operator-saved-workspace]').count(),0,'Offline uses the normal driver workspace.');
  assert.equal(await page.getByText('Reconnect & refresh',{exact:true}).count(),0);
  await saved.getByRole('button',{name:'Arrive at shipper',exact:true}).waitFor();
  assert.ok((await saved.innerText()).includes('Fixture Cold Storage'));
  assert.ok((await saved.innerText()).includes('Fixture Receiving'));
  assert.ok((await saved.innerText()).includes('FIX-100'));
  assert.equal(await saved.locator('dialog[open]').count(),0,'Cold launch cannot open a hidden scanner modal.');
  const savedAfter=await savedRecordMetadata(page);
  assert.equal(savedAfter.marker,savedBefore.marker,'Offline launch retains the same authorized account generation.');
  for(const kind of ['loads','route:'+loadId,'pay','wallet','truck'])assert.ok(savedAfter.rows.some(row=>row.kind===kind));
  const savedTabs=saved.getByRole('navigation',{name:'Operator tabs'});
  assert.deepEqual(await savedTabs.getByRole('button').allTextContents(),['LOAD','PAY','DOCS','TRUCK']);
  const screenshotDir=process.env.TEST_OPERATOR_OFFLINE_SCREENSHOTS;
  if (screenshotDir) {await mkdir(screenshotDir,{recursive:true});await page.screenshot({path:join(screenshotDir,'offline-load.png'),fullPage:true});}
  await savedTabs.getByRole('button',{name:'PAY',exact:true}).click();
  await saved.getByText(/\$750\.00/).waitFor();
  if (screenshotDir) await page.screenshot({path:join(screenshotDir,'offline-pay.png'),fullPage:true});
  await savedTabs.getByRole('button',{name:'DOCS',exact:true}).click();
  await saved.locator('summary').filter({hasText:'Current documents'}).click();
  await saved.getByText('Fixture truck registration',{exact:true}).waitFor();
  if (screenshotDir) await page.screenshot({path:join(screenshotDir,'offline-docs.png'),fullPage:true});
  await savedTabs.getByRole('button',{name:'TRUCK',exact:true}).click();
  await saved.getByText('Fixture service',{exact:true}).waitFor();
  await saved.getByText('$125.00',{exact:true}).first().waitFor();
  if (screenshotDir) await page.screenshot({path:join(screenshotDir,'offline-truck.png'),fullPage:true});
  assert.deepEqual(errors,[]);
  console.log('PASS — A new browser process opens the same driver app without any network; all four ordinary tabs remain usable.');

  await page.evaluate(()=>localStorage.removeItem('road-ready-leased-operator-v1'));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByLabel('Operator email',{exact:true}).waitFor({timeout:15000});
  assert.equal(await page.locator('[data-driver-portal]').count(),0);
  assert.ok(!(await page.locator('body').innerText()).includes('FIX-100'));
  console.log('PASS — A cached public app shell without its signed-in identity never displays the previous driver’s records.');

  for (const suffix of ['/operator?code=fixture-private-token','/operator/confirm?token_hash=fixture-private-token','/operator?notice=fixture-private-notice']) {
    const callback=await context.newPage();
    await assert.rejects(()=>callback.goto(origin+suffix,{waitUntil:'domcontentloaded',timeout:10000}));
    await callback.close();
  }
  console.log('PASS — Sign-in callbacks and all query-bearing operator navigations stay network-only while offline.');

  emptyContext=await launch(emptyProfile);await isolateOfflineContext(emptyContext);
  const empty=await emptyContext.newPage();
  await assert.rejects(()=>empty.goto(origin+'/operator',{waitUntil:'domcontentloaded',timeout:10000}));
  assert.ok(!(await empty.locator('body').innerText()).includes('FIX-100'));
  console.log('PASS — Fresh installation without a prepared app or identity cannot open another account’s saved data.');
} catch (error) {
  if (lastPage&&!lastPage.isClosed()) {
    console.error('Fixture page at failure:',await lastPage.locator('body').innerText().catch(()=>''));
    console.error('Saved records at failure:',await lastPage.evaluate(()=>new Promise(resolve=>{
      const opening=indexedDB.open('road-ready-operator-offline-v1');opening.onerror=()=>resolve(null);
      opening.onsuccess=()=>{const db=opening.result;if(!db.objectStoreNames.contains('records')){db.close();resolve(null);return;}
        const tx=db.transaction('records'),request=tx.objectStore('records').getAll();request.onsuccess=()=>resolve(JSON.stringify(request.result.map(({kind,type,operatorId})=>({kind,type,operatorId}))));tx.oncomplete=()=>db.close();};
    })).catch(()=>null));
  }
  throw error;
} finally {
  await emptyContext?.close();await context?.close();
  for (const socket of proxySockets) socket.destroy();
  await new Promise(resolve=>proxy.close(resolve));
  await Promise.all([rm(profile,{recursive:true,force:true}),rm(emptyProfile,{recursive:true,force:true})]);
}
