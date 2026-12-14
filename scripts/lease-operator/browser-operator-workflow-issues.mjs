// Local mobile fixture only. No real stop, document or email is submitted.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=process.env.TEST_ENGINE==='webkit'?await webkit.launch({headless:true}):await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:['--no-sandbox']});
const loadId='00000000-0000-4000-8000-000000000003',operatorId='00000000-0000-4000-8000-000000000002';
const writes=[];
let fixture,reads=0;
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
        writes.push(req.postDataJSON().p_action);
        await route.fulfill({status:400,json:{code:'22023',message:'This load is no longer active. Check with dispatch.'}});
        return true;
      }
      if(name==='rr_lease_loads'&&writes.length){
        if(url.searchParams.get('id')?.startsWith('in.(')&&url.searchParams.get('operator_id')?.startsWith('eq.')){
          assert.equal(url.searchParams.get('id'),'in.('+loadId+')');
          assert.equal(url.searchParams.get('operator_id'),'eq.'+operatorId);
          reads++;
        }
        await route.fulfill({json:[{id:loadId,operator_id:operatorId,load_number:'FIX-100',status:'closed',
          broker_name:'Fixture brokerage',actual_delivery_date:'2025-01-02',load_type:'FREIGHT',steps:[]}]});
        return true;
      }
      if(req.method()==='POST'&&(/send|notify|upload/.test(name)||url.pathname.includes('/functions/v1/')))writes.push(name);
      return false;
    }
  });
  const {page}=fixture;
  page.setDefaultTimeout(15000);
  await page.getByRole('button',{name:'Arrive at shipper',exact:true}).tap();
  const banner=page.getByRole('complementary',{name:'Saved steps'});
  const summary=banner.getByRole('button',{name:/Saved steps need attention/});
  await summary.waitFor();
  // Reopen the app after the active week has changed. The held step remains
  // visible even when the load is now outside this week's history.
  await page.reload({waitUntil:'domcontentloaded'});
  await summary.waitFor();
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  await page.getByRole('heading',{name:'MyLoad · Inbox',exact:true}).waitFor();
  await page.getByLabel('Search driver, load number, broker or city',{exact:true}).waitFor({timeout:5500});
  assert.equal(await summary.getAttribute('aria-expanded'),'false');
  await summary.tap();
  await banner.getByText('Load #FIX-100 · Closed',{exact:true}).waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'),'true');
  const text=await banner.innerText();
  assert.match(text,/Fixture driver/);assert.match(text,/Pickup 1 · Arrival/);
  assert.match(text,/no longer active/);assert.match(text,/no server time/);assert.match(text,/dispatch/);
  assert.doesNotMatch(text,/original is safe|open the delivery/i);
  assert.equal(await banner.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
  await banner.getByRole('button',{name:'Check updates'}).tap();
  await banner.getByText('One saved step still needs attention.').waitFor();
  await banner.getByText('Load #FIX-100 · Closed',{exact:true}).waitFor();
  assert.ok(reads>=2);
  if(process.env.TEST_SCREENSHOT)await page.screenshot({path:process.env.TEST_SCREENSHOT});
  await banner.getByRole('button',{name:'Open Load #FIX-100'}).tap();
  const target=page.getByRole('region',{name:'Saved load'});
  await target.getByText(/Tap the load to see its history/).waitFor();
  assert.match(await target.innerText(),/FIX-100/);
  await target.getByRole('button',{name:/All loads/}).tap();
  await target.waitFor({state:'hidden'});
  await summary.waitFor();
  assert.equal(await banner.count(),1);
  assert.deepEqual(writes,['arrive']);
  fixture.check();
  console.log('PASS — saved stop details, scoped status check and historical load navigation on mobile');
}catch(error){
  if(fixture)console.error(await fixture.page.locator('body').innerText(),writes);
  throw error;
}finally{await browser.close();}
