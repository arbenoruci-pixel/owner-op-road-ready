// Production /operator, three synthetic memberships and a real cold offline
// process restart. The owner is last in the server response, as in the report.
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {createServer,request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const upstream=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000');
assert.ok(['127.0.0.1','localhost'].includes(upstream.hostname),'Use a local compiled RoadReady server.');
assert.equal(upstream.protocol,'http:');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const profile=await mkdtemp(join(tmpdir(),'operator-workspace-selection-'));
const viewport={width:390,height:844};
const sockets=new Set();
let networkLost=false;
const proxy=createServer((incoming,outgoing)=>{
  if(networkLost){incoming.socket.destroy();return;}
  const forwarded=request(new URL(incoming.url,upstream),{method:incoming.method,headers:{...incoming.headers,host:upstream.host}},response=>{
    outgoing.writeHead(response.statusCode,response.headers);response.pipe(outgoing);
  });
  forwarded.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end();});
  incoming.on('aborted',()=>forwarded.destroy());incoming.pipe(forwarded);
});
proxy.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+proxy.address().port;
process.env.TEST_OPERATOR_ORIGIN=origin;
const {visit}=await import('./browser-arrival-email.mjs');
const id=value=>'00000000-0000-4000-8000-'+String(value).padStart(12,'0');
const userId=id(1),ownerId=id(12),firstId=id(2),loadId=id(3);
const members=[
  {id:firstId,workspace_kind:'leased',carrier_user_id:userId,driver_user_id:id(21),company_name:'Fixture Lumi',driver_name:'Fixture Fatlum'},
  {id:id(22),workspace_kind:'leased',carrier_user_id:userId,driver_user_id:id(23),company_name:'Fixture other carrier',driver_name:'Fixture other driver'},
  {id:ownerId,workspace_kind:'carrier',carrier_user_id:userId,company_name:'Fixture owner carrier',driver_name:'Fixture Arben'},
];
const load={id:loadId,operator_id:ownerId,load_number:'OWNER-207',broker_name:'Fixture owner brokerage',status:'assigned',
  load_type:'FREIGHT',pickup_address:'100 Owner Pickup Road, Chicago, IL 60601',delivery_address:'200 Owner Delivery Road, Madison, WI 53703',
  billing_channel:'FIRSTLINE_FACTORED',broker_rules:{brokerEmail:'owner-load@example.test'},steps:[]};
const launch=()=>chromium.launchPersistentContext(profile,{headless:true,
  executablePath:process.env.TEST_CHROMIUM_PATH||undefined,viewport,isMobile:true,hasTouch:true,serviceWorkers:'allow'});

async function records(page){
  return page.evaluate(async()=>{
    if(!(await indexedDB.databases()).some(db=>db.name==='road-ready-operator-offline-v1'))return [];
    return new Promise((resolve,reject)=>{
      const opening=indexedDB.open('road-ready-operator-offline-v1');
      opening.onerror=()=>reject(opening.error);
      opening.onsuccess=()=>{const db=opening.result,tx=db.transaction('records'),read=tx.objectStore('records').getAll();
        read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);tx.oncomplete=()=>db.close();};
    });
  });
}
async function waitSaved(page,predicate,message){
  const until=Date.now()+20000;
  while(Date.now()<until){const saved=await records(page);if(predicate(saved))return saved;await new Promise(resolve=>setTimeout(resolve,100));}
  assert.fail(message);
}
async function openColdOffline(){
  context=await launch();
  await context.routeWebSocket('**/*',socket=>socket.close());
  await context.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin&&req.method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue();
    return route.abort('internetdisconnected');
  });
  await context.setOffline(true);
  const page=await context.newPage();lastPage=page;page.setDefaultTimeout(15000);
  const response=await page.goto(origin+'/operator',{waitUntil:'domcontentloaded',timeout:30000});
  assert.equal(response.status(),200);assert.equal(response.headers()['x-myload-offline'],'1');
  const saved=page.locator('[data-operator-saved-workspace]');await saved.waitFor();
  await saved.getByText(load.pickup_address,{exact:true}).waitFor();
  await saved.getByText(load.delivery_address,{exact:true}).waitFor();
  assert.equal(await saved.getByRole('combobox').inputValue(),ownerId);
  assert.ok((await saved.locator('header').first().innerText()).includes('Fixture Arben'));
  return {context,page,saved};
}

let context,lastPage;
try{
  context=await launch();
  const fixture=await visit(null,viewport,{context,serviceWorkers:'allow',seedSessionOnce:true,ready:false,
    configureStops:stops=>{
      stops[0].place='Owner fixture pickup';stops[0].address=load.pickup_address;stops[0].reference='OWNER-PICKUP';
      stops[1].place='Owner fixture delivery';stops[1].address=load.delivery_address;stops[1].reference='OWNER-DELIVERY';
    },
    intercept:async({req,url,route})=>{
      if(!url.hostname.endsWith('.supabase.co'))return false;
      const name=url.pathname.split('/').pop();
      if(name==='rr_lease_open_driver_workspace'){await route.fulfill({json:members});return true;}
      if(name==='rr_lease_loads'){await route.fulfill({json:url.searchParams.get('operator_id')==='eq.'+ownerId?[load]:[]});return true;}
      assert.ok(!/stop_done|stop_arrive|arrival.*mail|commit-upload|save-assigned|send/i.test(name),'Opening saved information must not mutate a driver record: '+req.method()+' '+name);
      return false;
    },
  });
  const page=fixture.page;lastPage=page;
  await page.getByText('Owner fixture pickup',{exact:true}).waitFor({timeout:30000});
  await waitSaved(page,rows=>rows.some(row=>row.type==='selection'&&row.userId===userId&&row.operatorId===ownerId)&&
    ['loads','route:'+loadId].every(kind=>rows.some(row=>row.type==='snapshot'&&row.operatorId===ownerId&&row.kind===kind)),
    'Online own workspace did not save its selection and confirmed load information.');
  await page.locator('summary[aria-label="Profile"]').click();
  await page.getByRole('button',{name:'Saved information · Offline ready',exact:true}).waitFor({timeout:40000});
  await page.locator('summary[aria-label="Profile"]').click();
  const before=await records(page);
  assert.equal(before.find(row=>row.type==='membership').value.operators[0].id,firstId);
  assert.ok(before.some(row=>row.type==='snapshot'&&row.kind==='loads'&&row.operatorId===ownerId&&row.value.loads[0].id===loadId));
  assert.ok(!before.some(row=>row.type==='snapshot'&&row.operatorId===firstId));
  fixture.check();assert.equal(fixture.arrivals(),0);assert.deepEqual(fixture.completions,[]);
  console.log('PASS — Three verified memberships arrive with Fatlum first; the live own workspace saves its exact selection and actual loads.');

  await context.close();context=null;
  networkLost=true;for(const socket of sockets)socket.destroy();
  let cold=await openColdOffline();context=cold.context;lastPage=cold.page;
  await cold.saved.getByText('OWNER-PICKUP',{exact:true}).waitFor();
  await cold.saved.getByText('OWNER-DELIVERY',{exact:true}).waitFor();
  const tabs=cold.saved.getByRole('navigation',{name:'Operator tabs'});
  assert.deepEqual(await tabs.getByRole('button').allTextContents(),['LOAD','PAY','DOCS','TRUCK']);
  for(const tab of ['PAY','DOCS','TRUCK','LOAD']){
    await tabs.getByRole('button',{name:tab,exact:true}).click();
    assert.equal(await tabs.getByRole('button',{name:tab,exact:true}).getAttribute('aria-pressed'),'true');
  }
  const screenshotDir=process.env.TEST_OPERATOR_OFFLINE_SCREENSHOTS;
  if(screenshotDir){await mkdir(screenshotDir,{recursive:true});await cold.page.screenshot({path:join(screenshotDir,'offline-own-workspace.png'),fullPage:true});}
  console.log('PASS — The entire browser process closes; a real no-network cold launch restores Arben’s own pickup and delivery with all four tabs responding.');

  await cold.saved.getByRole('combobox').selectOption(firstId);
  await cold.saved.getByText('No load information has been saved on this phone yet.',{exact:false}).waitFor();
  await waitSaved(cold.page,rows=>rows.some(row=>row.type==='selection'&&row.operatorId===firstId),
    'Explicit saved-workspace picker choice was not persisted.');
  await context.close();context=null;
  cold=await openColdOffline();context=cold.context;lastPage=cold.page;
  console.log('PASS — A remembered workspace with no saved data falls back to the owner’s saved loads on the next cold offline launch.');

  await cold.saved.getByRole('button',{name:'Sign out',exact:true}).click();
  await cold.page.getByLabel('Operator email',{exact:true}).waitFor();
  assert.equal(await cold.page.locator('[data-operator-saved-workspace]').count(),0);
  assert.ok(!(await cold.page.locator('body').innerText()).includes('OWNER-207'));
  console.log('PASS — Offline sign-out removes the selected workspace and private load information from view.');
}catch(error){
  if(lastPage&&!lastPage.isClosed())console.error('Workspace fixture at failure:',await lastPage.locator('body').innerText().catch(()=>''));
  throw error;
}finally{
  await context?.close();for(const socket of sockets)socket.destroy();
  await new Promise(resolve=>proxy.close(resolve));await rm(profile,{recursive:true,force:true});
}
