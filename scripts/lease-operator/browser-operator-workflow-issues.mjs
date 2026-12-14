// Local mobile fixture only. No real stop, document or email is submitted.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=process.env.TEST_ENGINE==='webkit'?await webkit.launch({headless:true}):await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:['--no-sandbox']});
const loadId='00000000-0000-4000-8000-000000000003',operatorId='00000000-0000-4000-8000-000000000002';
const real={id:loadId,operator_id:operatorId,load_number:'70299718',broker_name:'Fixture brokerage',
  load_type:'FREIGHT',steps:[],billing_channel:'FIRSTLINE_FACTORED',broker_rules:{}};
const cancelled=['TEST-70299718-1212','TEST-70299718-1212-R2'].map((load_number,i)=>({
  ...real,id:'00000000-0000-4000-8000-00000000000'+(i+4),load_number,status:'cancelled',cancelled_at:'2025-01-03T15:00:00Z',
}));
const writes=[],reads=[],outages=[];
let fixture,lookupAvailable=true;

// Use the account and epoch created by an actual held Arrival on this phone.
// Add two historic Finish stop requests directly in the isolated test context.
async function commands(page,seed=[]){
  return page.evaluate(async seed=>{
    const db=await new Promise((resolve,reject)=>{
      const open=indexedDB.open('road-ready-operator-workflow-v1',1);
      open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
    });
    try{
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('commands',seed.length?'readwrite':'readonly');
        const store=tx.objectStore('commands'),rows=store.getAll();
        tx.oncomplete=()=>resolve(rows.result);
        tx.onabort=()=>reject(tx.error);
        rows.onsuccess=()=>{
          if(!seed.length)return;
          const held=rows.result.find(r=>r.action==='arrive'&&r.state==='review');
          if(!held){tx.abort();return;}
          seed.forEach(({id:loadId},i)=>{
            const requestId=crypto.randomUUID(),stopKey='delivery-1',action='complete';
            const payload={driverVersion:'initial',routeVersion:'initial'};
            const signature=JSON.stringify({action,kind:'workflow',loadId,payload,stopKey});
            const dedupeKey=JSON.stringify(['workflow',loadId,stopKey,action,'initial','initial']);
            store.add({...held,id:requestId,requestId,loadId,stopKey,action,payload,signature,dedupeKey,
              dedupe:JSON.stringify([held.scope,held.epoch,dedupeKey]),sequence:held.sequence+i+1,dependencies:[]});
          });
        };
      });
    }finally{db.close();}
  },seed);
}

async function waitForCommands(page,predicate){
  const deadline=Date.now()+12000;
  do{
    const rows=await commands(page);
    if(predicate(rows))return rows;
    await new Promise(resolve=>setTimeout(resolve,100));
  }while(Date.now()<deadline);
  throw Error('Saved alerts did not reach the expected state');
}
try{
  fixture=await visit(browser,{width:375,height:812},{owner:true,pickupTools:true,
    configureStops(stops){
      for(const stop of stops)Object.assign(stop,{terminalWorkflow:true,terminalProgress:{},bolFiles:[],pods:[],
        terminalRules:{sendDocument:true,awaitBrokerOk:stop.kind==='pickup'},workflowRouteVersion:'initial',workflowDriverVersion:'initial'});
      stops[0].key='b'.repeat(32)+'-1';
    },
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(req.method()==='OPTIONS')return false;
      if(['rr_company_ai_control_status','rr_company_broker_watch_status'].includes(name)){
        await route.fulfill({json:{owner:false,enabled:false}});return true;
      }
      if(name==='rr_company_health_status'){
        await route.fulfill({json:{issues:[],openCount:0,verifiedRecoveries:0,lastScan:null}});return true;
      }
      if(name==='rr_company_broker_mail_routes'){
        await route.fulfill({json:{watchEnabled:false,brokerEmail:null,settings:{},stale:false}});return true;
      }
      if(['rr_lease_settlements','rr_company_pending_admin_invites','rr_lease_freight_payments','rr_lease_pod_invoice_drafts',
        'rr_lease_wallet_documents','rr_lease_wallet_requirements','rr_lease_adjustments','rr_lease_driver_weekly_cost_rates',
        'rr_lease_maintenance_receipt_history','rr_lease_own_pay_weeks','rr_driver_quarter_activity','rr_driver_quarter_legacy_loads',
        'rr_broker_driver_requirements_for_load','rr_lease_owner_legacy_loads','rr_pickup_attachments','rr_pickup_bol_list'].includes(name)){
        await route.fulfill({json:[]});return true;
      }
      if(name==='rr_pickup_mail_status'){
        await route.fulfill({json:{status:'unavailable',reason:'Confirm loading first.'}});return true;
      }
      if(name==='rr_driver_workflow_apply'){
        const body=req.postDataJSON();
        assert.equal(body.p_load_id,loadId);
        assert.equal(body.p_operator_id,operatorId);
        writes.push(body.p_action);
        await route.fulfill({status:400,json:{code:'22023',message:'This load is no longer active. Check with dispatch.'}});
        return true;
      }
      if(name==='rr_lease_loads'&&req.method()==='GET'){
        const current=writes.length?{...real,status:'closed',actual_delivery_date:'2025-01-02'}:{
          ...real,status:'assigned',pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Madison, WI 53703'};
        const filter=url.searchParams.get('id');
        if(filter?.startsWith('in.(')&&url.searchParams.get('operator_id')?.startsWith('eq.')){
          const ids=filter.slice(4,-1).split(','),loads=[current,...cancelled].filter(l=>ids.includes(l.id));
          assert.equal(ids.length,loads.length);
          assert.equal(url.searchParams.get('operator_id'),'eq.'+operatorId);
          reads.push(ids);
          if(!lookupAvailable){
            outages.push(ids);
            await route.fulfill({status:503,json:{message:'Synthetic load status interruption'}});
          }
          else await route.fulfill({json:loads});
          return true;
        }
        await route.fulfill({json:[current]});
        return true;
      }
      if(name==='rr_lease_driver_route')assert.equal(req.postDataJSON().p_load_id,loadId,'No routes needed for retired tests');
      if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.startsWith('/rest/v1/rpc/')&&[
        'rr_lease_open_driver_workspace','rr_company_my_offices','rr_lease_driver_route','rr_driver_notices','rr_driver_stop_mail_receipts',
        'rr_pod_delivery_outcomes','rr_driver_open_terminal_loads','rr_lease_step3_pod_status','rr_driver_detention_stops',
        'rr_lease_pod_correction_loads','rr_company_billing_status',
      ].includes(name))){
        writes.push(name);await route.abort();return true;
      }
      return false;
    }
  });
  const {page}=fixture;
  page.setDefaultTimeout(15000);
  await page.getByRole('button',{name:'Arrive at shipper',exact:true}).tap();
  const banner=page.getByRole('complementary',{name:'Saved steps'});
  const summary=banner.getByRole('button',{name:/Saved steps need attention/});
  const dismissed=page.locator('summary').filter({hasText:/Dismissed alerts · 1/});
  const loadTab=page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button',{name:/^load$/i});
  const realRow=rows=>rows.find(row=>row.loadId===loadId);
  const retired=rows=>cancelled.every(load=>rows.some(row=>row.loadId===load.id&&
    row.action==='complete'&&row.state==='archived'&&row.archivedState==='review'));
  const checkOneAlert=async()=>{
    await summary.filter({hasText:/Saved steps need attention · 1/}).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'),'false');
    assert.doesNotMatch(await banner.innerText(),/TEST-|Finish stop/);
  };
  async function restart(){
    // Let WebKit finish the background wallet reads before unloading the page.
    await page.waitForLoadState('networkidle');
    await page.reload({waitUntil:'domcontentloaded'});
  }
  await summary.waitFor();
  const [original]=await commands(page,cancelled);
  assert.equal(original.state,'review');
  // No Details tap. Retire the two rehearsals using the actual workspace
  // lookup, preserving the real assignment with the same number.
  await restart();
  const archived=await waitForCommands(page,retired);
  await checkOneAlert();
  assert.deepEqual(realRow(archived),original);
  assert.ok(cancelled.every(load=>reads.some(ids=>ids.includes(load.id))));
  assert.equal(await dismissed.count(),0);
  // A status outage on the next start must not bring the TEST alerts back.
  lookupAvailable=false;
  await restart();
  await checkOneAlert();
  await page.waitForLoadState('networkidle');
  assert.deepEqual(outages.at(-1),[loadId],'Only the real load still needs a status lookup');
  assert.ok(retired(await commands(page)));
  lookupAvailable=true;
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  await page.getByRole('heading',{name:'MyLoad · Inbox',exact:true}).waitFor();
  await page.getByLabel('Search driver, load number, broker or city',{exact:true}).waitFor({timeout:5500});
  assert.equal(await summary.getAttribute('aria-expanded'),'false');
  await summary.tap();
  await banner.getByText('Load #70299718 · Closed',{exact:true}).waitFor();
  await banner.getByText(/no server time/i).waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'),'true');
  const text=await banner.innerText();
  assert.match(text,/Fixture driver/);assert.match(text,/Pickup 1 · Arrival/);
  assert.match(text,/no longer active/i);assert.match(text,/no server time/i);assert.match(text,/dispatch/i);
  assert.doesNotMatch(text,/original is safe|open the delivery|TEST-|Finish stop|unavailable in your workspace/i);
  assert.equal(await banner.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
  await banner.getByRole('button',{name:'Copy details',exact:true}).tap();
  await banner.getByText('Details copied.',{exact:true}).waitFor();
  const copied=await page.evaluate(()=>window.fixtureClipboard);
  assert.match(copied,/Fixture driver.*Load #70299718.*Pickup 1 · Arrival.*no server time/i);
  assert.doesNotMatch(copied,/TEST-|Finish stop|@/);
  await Promise.all([
    page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname.endsWith('/rr_lease_loads')&&url.searchParams.get('id')==='in.('+loadId+')'&&response.ok();
    }),
    banner.getByRole('button',{name:'Check updates'}).tap(),
  ]);
  await banner.getByText('One saved step still needs attention.').waitFor();
  await banner.getByText('Load #70299718 · Closed',{exact:true}).waitFor();
  if(process.env.TEST_SCREENSHOT)await page.screenshot({path:process.env.TEST_SCREENSHOT});
  await banner.getByRole('button',{name:'Open Load #70299718'}).tap();
  const target=page.getByRole('region',{name:'Saved load'});
  await target.getByText(/Tap the load to see its history/).waitFor();
  assert.match(await target.innerText(),/70299718/);
  await target.getByRole('button',{name:/All loads/}).tap();
  await target.waitFor({state:'hidden'});
  await checkOneAlert();
  assert.equal(await loadTab.getAttribute('aria-pressed'),'true');
  await summary.tap();
  await banner.getByRole('button',{name:'Dismiss alert',exact:true}).tap();
  await dismissed.waitFor();
  await summary.waitFor({state:'hidden'});
  assert.deepEqual(realRow(await commands(page)),{...original,alertDismissed:true});
  await restart();
  await dismissed.waitFor();
  assert.equal(await summary.count(),0);
  assert.equal(await loadTab.getAttribute('aria-pressed'),'true');
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  await page.getByRole('heading',{name:'MyLoad · Inbox',exact:true}).waitFor();
  await dismissed.waitFor({state:'hidden'});
  await loadTab.tap();
  await dismissed.tap();
  const history=dismissed.locator('..');
  await history.getByText(/Load #70299718/).first().waitFor();
  assert.doesNotMatch(await history.innerText(),/TEST-|Finish stop/);
  assert.ok(await history.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await history.getByRole('button',{name:'Restore alert',exact:true}).tap();
  await dismissed.waitFor({state:'hidden'});
  await summary.waitFor();
  await banner.getByText('Load #70299718 · Closed',{exact:true}).waitFor();
  const restored=await commands(page);
  assert.deepEqual(realRow(restored),{...original,alertDismissed:false});
  assert.ok(retired(restored));
  assert.deepEqual(writes,['arrive']);
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
  fixture.check();
  console.log('PASS — automatic test retirement, scoped status checks, history, dismiss and restore on mobile');
}catch(error){
  if(fixture)console.error(await fixture.page.locator('body').innerText(),{writes,reads});
  throw error;
}finally{await browser.close();}
