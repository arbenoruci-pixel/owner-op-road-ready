// Run against a local RoadReady app. Service workers are blocked here so this
// suite isolates saved-data/auth boundaries; browser-operator-offline-launch.mjs
// separately verifies a genuinely disconnected cold launch through the worker.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,...(process.env.TEST_CHROMIUM_PATH?{executablePath:process.env.TEST_CHROMIUM_PATH}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
const viewport={width:390,height:844};
const userId='00000000-0000-4000-8000-000000000001';
const operatorId='00000000-0000-4000-8000-000000000002';
const otherUserId='00000000-0000-4000-8000-000000000051';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1kAAAAASUVORK5CYII=','base64');
const sha256=createHash('sha256').update(png).digest('hex');
const walletDoc={id:'00000000-0000-4000-8000-000000000041',operator_id:operatorId,slot_key:'license:fixture',category:'license',
  title:'Fixture driver license',file_name:'fixture-driver-license.png',mime_type:'image/png',byte_size:png.length,sha256,
  storage_backend:'database',chunk_count:1,is_ready:true,is_current:true,revision:1,issued_on:'2026-01-01',expires_on:'2030-12-31'};
const unopenedDoc={...walletDoc,id:'00000000-0000-4000-8000-000000000042',slot_key:'insurance:fixture',category:'insurance',
  title:'Fixture insurance not opened',file_name:'fixture-insurance.png'};
const loadDoc={id:'00000000-0000-4000-8000-000000000045',load_id:'00000000-0000-4000-8000-000000000003',kind:'bol',
  file_name:'fixture-pickup-bol.png',mime_type:'image/png',byte_size:png.length,sha256,storage_backend:'database',
  chunk_count:1,is_ready:true,is_current:true,revision:1};
const week={settlement_id:'00000000-0000-4000-8000-000000000043',operator_id:operatorId,week_start:'2026-12-07',status:'issued',
  invoice_gross_cents:100000,fee_eligible_gross_cents:100000,lumper_reimbursement_cents:0,credit_cents:0,
  gross_cents:100000,estimated_net_cents:75000,verified_net_cents:75000,negative_balance_cents:0,net_cents:75000,load_count:1};
const maintenance={id:'00000000-0000-4000-8000-000000000044',operator_id:operatorId,recorded_date:'2026-12-09',
  vendor:'Fixture service garage',description:'Fixture oil change',expense_category:'maintenance',amount_cents:12500,
  asset_type:'truck',odometer:123456,receipt:null};
const results=[];

async function readRecords(page) {
  return page.evaluate(async()=>{
    const name='road-ready-operator-offline-v1';
    if(!(await indexedDB.databases()).some(db=>db.name===name))return [];
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try {return await new Promise((resolve,reject)=>{const r=db.transaction('records').objectStore('records').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
    finally {db.close();}
  });
}
async function until(check,message,{timeout=10000}={}) {
  const start=Date.now();
  while(Date.now()-start<timeout){if(await check())return;await new Promise(resolve=>setTimeout(resolve,40));}
  assert.fail(message);
}
async function waitSnapshot(page,kind) {
  await until(async()=>(await readRecords(page)).some(row=>row.type==='snapshot'&&row.kind===kind),'Missing durable '+kind+' snapshot');
}
async function tab(page,name) {
  try {await page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button',{name,exact:true}).click();}
  catch(error){
    console.error('Tab failure body:',await page.locator('body').innerText());
    console.error('Development overlay:',await page.locator('nextjs-portal').evaluateAll(nodes=>nodes.map(node=>node.shadowRoot?.innerText||node.innerText)));
    throw error;
  }
}

async function fixture({initialOffline=false}={}) {
  const state={offline:initialOffline,denied:false,authHang:false,authDenied:false,requests:[],mutations:[],held:[]};
  const value=await visit(browser,viewport,{ready:!initialOffline,serviceWorkers:'block',seedSessionOnce:true,pickupTools:true,
    beforeNavigate:async({context})=>context.addInitScript(({offline})=>{
      if(offline&&!localStorage.getItem('fixture-data-offline'))localStorage.setItem('fixture-data-offline','1');
      Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>localStorage.getItem('fixture-data-offline')!=='1'});
    },{offline:initialOffline}),
    intercept:async({req,url,route})=>{
      if(!url.hostname.endsWith('.supabase.co')&&!url.pathname.startsWith('/api/'))return false;
      const name=url.pathname.split('/').pop();
      state.requests.push({name,method:req.method(),path:url.pathname});
      if(req.method()==='OPTIONS'){await route.fulfill({status:204});return true;}
      if(url.pathname.startsWith('/auth/')){
        if(name==='logout'){await route.fulfill({status:204});return true;}
        if(name==='token'&&state.authHang){state.held.push(route);return true;}
        if(state.authDenied){await route.fulfill({status:403,json:{code:'session_not_found',message:'Session revoked'}});return true;}
        if(state.offline){await route.abort('internetdisconnected');return true;}
        return false;
      }
      if(state.offline){await route.abort('internetdisconnected');return true;}
      if(name==='rr_lease_open_driver_workspace'&&state.denied){await route.fulfill({status:403,json:{code:'42501',message:'permission denied'}});return true;}
      if(/stop_(done|arrive)|save_|attachment_file|rr-broker|mail|commit-upload|send/i.test(name)
        && !['rr_driver_stop_mail_receipts'].includes(name))state.mutations.push(name);
      let data;
      switch(name){
        case 'rr_lease_documents':
          data=url.searchParams.has('kind')?null:url.searchParams.has('id')?loadDoc:[loadDoc];break;
        case 'rr_lease_download_chunk':
          assert.equal(req.postDataJSON().p_document_id,loadDoc.id);assert.equal(req.postDataJSON().p_index,0);data=png.toString('base64');break;
        case 'rr_lease_wallet_documents':
          data=url.searchParams.get('category')?.startsWith('eq.')?[]:[walletDoc,unopenedDoc];break;
        case 'rr_lease_wallet_requirements': data=[];break;
        case 'rr_lease_wallet_download_chunk':
          assert.equal(req.postDataJSON().p_document_id,walletDoc.id);assert.equal(req.postDataJSON().p_index,0);data=png.toString('base64');break;
        case 'rr_lease_settlement_totals':data=[week];break;
        case 'rr_lease_settlements':case 'rr_lease_adjustments':case 'rr_lease_driver_weekly_cost_rates':data=[];break;
        case 'rr_lease_maintenance_receipt_history':data=[maintenance];break;
        default:return false;
      }
      await route.fulfill({json:data});return true;
    }});
  return {...value,state,async offline(next=true){state.offline=next;await value.page.evaluate(next=>{
    localStorage.setItem('fixture-data-offline',next?'1':'0');window.dispatchEvent(new Event(next?'offline':'online'));
  },next);},async close(){for(const route of state.held)await route.abort().catch(()=>{});await value.context.close();}};
}

async function saveAllTabs(f) {
  const {page}=f;
  await waitSnapshot(page,'loads');
  await waitSnapshot(page,'route:00000000-0000-4000-8000-000000000003');
  await waitSnapshot(page,'docs:00000000-0000-4000-8000-000000000003');
  await page.locator('summary').filter({hasText:/^Load Details$/}).click();
  await page.getByRole('button',{name:'bol · '+loadDoc.file_name,exact:true}).click();
  await page.getByRole('img',{name:loadDoc.file_name,exact:true}).waitFor();
  await until(async()=>(await readRecords(page)).some(row=>row.type==='original'&&row.document?.id===loadDoc.id),'Opened load original was not saved');
  await tab(page,'PAY');
  await page.getByText('$750.00',{exact:true}).waitFor();
  await waitSnapshot(page,'pay');
  await tab(page,'TRUCK');
  await page.getByText('Fixture service garage',{exact:true}).first().waitFor();
  await waitSnapshot(page,'truck');
  await tab(page,'DOCS');
  await page.getByRole('heading',{name:'Documents',exact:true}).waitFor();
  await page.locator('summary').filter({hasText:'Current documents'}).click();
  const license=page.locator('details').filter({has:page.locator('summary').filter({hasText:'Fixture driver license'})}).last();
  await license.locator('summary').first().click();
  await license.getByRole('button',{name:'Open original',exact:true}).click();
  await page.getByRole('img',{name:'Fixture driver license',exact:true}).waitFor();
  await waitSnapshot(page,'wallet');
  await until(async()=>(await readRecords(page)).some(row=>row.type==='original'&&row.document?.id===walletDoc.id),'Opened verified original was not saved');
  f.check();
}

async function savedViewsAndOriginal() {
  const f=await fixture();
  try {
    await saveAllTabs(f);
    await f.offline();
    await f.page.reload({waitUntil:'domcontentloaded'});
    const saved=f.page.locator('[data-operator-saved-workspace]');
    await saved.waitFor();
    await saved.getByText('Fixture Cold Storage',{exact:true}).waitFor();
    await saved.getByText('PU-FIX-123',{exact:true}).waitFor();
    assert.match(await saved.innerText(),/312-555-0136/);
    assert.match(await saved.innerText(),/200 Fixture Way, Madison/);
    assert.equal(await saved.getByRole('button',{name:/Complete|Finish pickup|Upload|Scan|Send|Arriv/i}).count(),0);
    if(process.env.TEST_OPERATOR_SCREENSHOT_DIR){
      await mkdir(process.env.TEST_OPERATOR_SCREENSHOT_DIR,{recursive:true});
      await f.page.screenshot({path:join(process.env.TEST_OPERATOR_SCREENSHOT_DIR,'operator-saved-load-mobile.png'),fullPage:true});
    }
    await tab(f.page,'PAY');
    assert.match(await saved.innerText(),/\$750\.00/);
    await tab(f.page,'TRUCK');
    assert.match(await saved.innerText(),/Fixture service garage/);
    assert.match(await saved.innerText(),/Fixture oil change/);
    assert.match(await saved.innerText(),/\$125\.00/);
    await tab(f.page,'DOCS');
    await saved.getByText('fixture-driver-license.png',{exact:true}).waitFor();
    await saved.getByText('Fixture insurance not opened',{exact:true}).waitFor();
    assert.match(await saved.innerText(),/File not downloaded on this phone/);
    await saved.locator('article').filter({hasText:walletDoc.file_name}).getByRole('button',{name:'Open saved file',exact:true}).click();
    const modal=f.page.getByRole('dialog',{name:'Saved document'});
    await modal.getByRole('img',{name:walletDoc.file_name,exact:true}).waitFor();
    const actual=await modal.getByRole('img').evaluate(async image=>{
      const data=await (await fetch(image.src)).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
    });
    assert.equal(actual,sha256,'Offline file bytes match the opened original');
    await modal.getByRole('button',{name:'Close',exact:true}).click();
    await saved.locator('article').filter({hasText:loadDoc.file_name}).getByRole('button',{name:'Open saved file',exact:true}).click();
    await modal.getByRole('img',{name:loadDoc.file_name,exact:true}).waitFor();
    await modal.getByRole('button',{name:'Close',exact:true}).click();
    assert.deepEqual(f.state.mutations,[]);assert.deepEqual(f.completions,[]);assert.equal(f.arrivals(),0);f.check();
    results.push('saved LOAD/PAY/DOCS/TRUCK information and SHA-verified original remain readable without API access; no mutations');

    // Logout is deliberately tested from the read-only view. The fixture API
    // keeps auth logout available so no external account is changed.
    await saved.getByRole('button',{name:'Sign out',exact:true}).click();
    await f.page.getByRole('heading',{name:'My loads & pay',exact:true}).waitFor({timeout:1500});
    assert.equal(await f.page.locator('[data-operator-saved-workspace]').count(),0);
    const marker=await f.page.evaluate(userId=>JSON.parse(localStorage.getItem('rr:operator-offline:account:'+userId)),userId);
    assert.equal(marker.blocked,true,'Logout durably blocks the former identity');
    await f.page.evaluate(({userId,otherUserId})=>{
      const segment=value=>btoa(JSON.stringify(value)).replaceAll('=','').replaceAll('+','-').replaceAll('/','_');
      const expires_at=Math.floor(Date.now()/1000)+3600;
      localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify({access_token:segment({alg:'HS256',typ:'JWT'})+'.'+segment({sub:otherUserId,exp:expires_at,role:'authenticated'})+'.c3ludGhldGlj',refresh_token:'fixture-other',token_type:'bearer',expires_in:3600,expires_at,user:{id:otherUserId,email:'other@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}}}));
    },{userId,otherUserId});
    await f.page.reload({waitUntil:'domcontentloaded'});
    await f.page.getByText('No saved workspace is available on this phone yet.',{exact:false}).waitFor();
    assert.doesNotMatch(await f.page.locator('body').innerText(),/FIX-100|Fixture Cold Storage|fixture-driver-license/);
    results.push('logout immediately clears private UI and durable access; a different account cannot open prior saved information');
  } finally {await f.close();}
}

async function deniedAndFirstUse() {
  const f=await fixture();
  try {
    await waitSnapshot(f.page,'loads');
    f.state.denied=true;
    await f.page.reload({waitUntil:'domcontentloaded'});
    await f.page.getByText('Could not verify your operator access.',{exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-operator-saved-workspace]').count(),0);
    assert.equal(await f.page.evaluate(id=>JSON.parse(localStorage.getItem('rr:operator-offline:account:'+id)).blocked,userId),true);
    await f.offline();
    await f.page.reload({waitUntil:'domcontentloaded'});
    await f.page.getByText('No saved workspace is available on this phone yet.',{exact:false}).waitFor();
    assert.doesNotMatch(await f.page.locator('body').innerText(),/FIX-100|Fixture Cold Storage/);
    assert.deepEqual(f.state.mutations,[]);f.check();
    results.push('authoritative HTTP 403 revokes the cached grant and remains revoked after an offline reload');
  } finally {await f.close();}
  const fresh=await fixture({initialOffline:true});
  try {
    await fresh.page.getByText('No saved workspace is available on this phone yet.',{exact:false}).waitFor();
    assert.equal(await fresh.page.locator('[data-operator-saved-workspace]').count(),0);
    assert.doesNotMatch(await fresh.page.locator('body').innerText(),/FIX-100|Fixture Cold Storage/);
    assert.deepEqual(fresh.state.mutations,[]);fresh.check();
    results.push('first offline use without a verified saved membership grants no workspace or document access');
  } finally {await fresh.close();}
}

async function stalledExpiredAuth() {
  const f=await fixture();
  try {
    await waitSnapshot(f.page,'loads');
    await waitSnapshot(f.page,'route:00000000-0000-4000-8000-000000000003');
    await f.page.evaluate(()=>{
      const key='road-ready-leased-operator-v1',session=JSON.parse(localStorage.getItem(key));
      session.expires_at=Math.floor(Date.now()/1000)-3600;localStorage.setItem(key,JSON.stringify(session));
    });
    f.state.authHang=true;
    await f.page.reload({waitUntil:'domcontentloaded'});
    const saved=f.page.locator('[data-operator-saved-workspace]');
    await saved.getByText('Fixture Cold Storage',{exact:true}).waitFor({timeout:4000});
    assert.ok(f.state.held.length>0,'The SDK attempted refresh and is still waiting for its network response');
    assert.equal(await saved.getByRole('button',{name:/Complete|Finish pickup|Upload|Scan|Send|Arriv/i}).count(),0);
    await tab(f.page,'DOCS');await tab(f.page,'TRUCK');await tab(f.page,'LOAD');
    assert.deepEqual(f.state.mutations,[]);f.check();
    results.push('an expired session with a stalled token-refresh request still opens the prior verified read-only information promptly');
    f.state.authHang=false;f.state.authDenied=true;
    for(const route of f.state.held.splice(0))await route.fulfill({status:403,json:{code:'refresh_token_not_found',message:'Invalid Refresh Token: Refresh Token Not Found'}});
    await f.page.getByRole('heading',{name:'My loads & pay',exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-operator-saved-workspace]').count(),0);
    assert.equal(await f.page.evaluate(id=>JSON.parse(localStorage.getItem('rr:operator-offline:account:'+id)).blocked,userId),true);
    await f.offline();
    await f.page.reload({waitUntil:'domcontentloaded'});
    await f.page.getByRole('heading',{name:'My loads & pay',exact:true}).waitFor();
    assert.doesNotMatch(await f.page.locator('body').innerText(),/FIX-100|Fixture Cold Storage/);
    f.check();
    results.push('an authoritative auth refresh rejection clears the saved UI and blocks cached access on the next offline launch');
  } finally {await f.close();}
}

try {
  await savedViewsAndOriginal();
  await deniedAndFirstUse();
  await stalledExpiredAuth();
  for(const result of results)console.log('PASS — '+result);
} finally {await browser.close();}
