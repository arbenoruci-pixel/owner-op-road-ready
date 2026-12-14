// Local-only Company Control regression. visit() blocks workers and intercepts external traffic.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const output=process.env.COMPANY_SCREENSHOTS;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const office={id:id(12),workspace_kind:'carrier',carrier_user_id:id(11),company_name:'Lakeside Express',driver_name:'Alex Miller'};
const driver={id:id(2),workspace_kind:'leased',carrier_user_id:id(11),driver_user_id:id(1),company_name:'Prairie Transport',driver_name:'Owen Reed'};
const week={operator_id:driver.id,week_start:'2026-11-30'};
const receipt={...week,paid_at:'2026-12-06T18:00:00Z',payment_amount_cents:251425};
const loads=['7314','8126','9375'].map((number,i)=>({
  id:id(100+i),operator_id:driver.id,load_number:number,broker_name:['Lakeview Freight','Summit Logistics','Harbor Transport'][i],
  gross_cents:[200000,155000,280000][i],load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',
  status:i===2?'picked_up':'closed',actual_delivery_date:i===2?null:'2026-12-03',
  pickup_address:'Chicago, IL',delivery_address:'Madison, WI',steps:[],broker_rules:{tripMileage:{loaded:150}},
  updated_at:'2026-12-07T15:00:00Z',
}));
const billing=loads.map((load,i)=>i===2?{load_id:load.id,status:'none',revision:0,can_edit:false}:{
  load_id:load.id,status:'invoiced',source:'outlook',invoice_number:'INV-'+load.load_number,
  invoiced_at:'2026-12-07T12:00:00Z',firstlineDelivery:i?'pending':'received',canConfirmDelivery:i===1,can_edit:true,revision:1,
});
const memo={memoId:'a'.repeat(64),messageId:'fixture-message-401',operatorId:driver.id,loadId:loads[2].id,loadNumber:loads[2].load_number,loadStatus:'picked_up',
  category:'temperature',quote:'RC 40°F and BOL 44°F. Please confirm.',sender:'broker@example.test',receivedAt:'2026-12-07T15:30:00Z'};
const tracking={...memo,memoId:'b'.repeat(64),messageId:'fixture-message-402',category:'tracking',
  quote:'Check tracking before delivery.',receivedAt:'2026-12-07T15:31:00Z'};
const reads=new Set(['rr_lease_open_driver_workspace','rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites',
  'rr_driver_notices','rr_driver_stop_mail_receipts','rr_driver_open_terminal_loads','rr_driver_detention_stops',
  'rr_lease_step3_pod_status','rr_lease_pod_correction_loads','rr_lease_pod_invoice_drafts','rr_lease_driver_route',
  'rr_company_billing_status','rr_company_health_status','rr_company_ai_control_status','rr_company_broker_watch_status',
  'rr_company_broker_memo_inbox','rr_company_broker_driver_auto_status','rr_company_proactive_status',
  'rr_company_freight_week','rr_lease_week_load_preview','rr_lease_week_work_index']);

async function scenario(browser,width){
  const writes=[];
  let archived=false,expectedArchive=null,withTracking=false;
  const fixture=await visit(browser,{width,height:844},{profile:'carrier',
    beforeNavigate:({page})=>page.clock.setFixedTime(new Date('2026-12-07T16:00:00Z')),
    intercept:async({url,req,route,stops})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').at(-1),q=url.searchParams;
      const reply=async json=>{await route.fulfill({json});return true;};
      if(expectedArchive!==null&&req.method()==='POST'&&url.hostname.endsWith('.supabase.co')&&
        url.pathname==='/rest/v1/rpc/rr_company_broker_memo_archive'){
        const {memoId,loadId,messageId}=memo;
        assert.deepEqual(req.postDataJSON(),{p_items:[{memoId,loadId,messageId}],p_archived:expectedArchive});
        archived=expectedArchive;
        expectedArchive=null;
        return reply(true);
      }
      if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.startsWith('/rest/v1/rpc/')&&reads.has(name))){
        writes.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply([office,driver]);
      if(name==='rr_company_pending_admin_invites'||name==='rr_lease_week_work_index')return reply([]);
      if(name==='rr_company_ai_control_status')return reply({provisioned:true,enabled:true,budgetCents:5000});
      if(name==='rr_company_broker_watch_status')return reply({owner:true,enabled:true,lastChecked:memo.receivedAt});
      if(name==='rr_company_broker_driver_auto_status'||name==='rr_company_proactive_status')return reply({enabled:false});
      if(name==='rr_company_broker_memo_inbox')return reply([{...memo,archived},{...memo,archived},...withTracking?[tracking]:[]]);
      if(name==='rr_company_health_status')return reply({issues:[],openCount:0});
      if(name==='rr_lease_loads'){
        const rows=loads.filter(l=>['operator_id','id','status'].every(key=>!q.has(key)||q.get(key).includes(l[key])));
        return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]:rows);
      }
      if(name==='rr_lease_documents')return reply([]);
      if(name==='rr_lease_driver_route'){
        const active=req.postDataJSON().p_load_id===loads[2].id;
        return reply([{...stops[0],place:'Lakeside Cold Storage',doneAt:active?'2026-12-07T14:00:00Z':'2026-12-03T13:00:00Z',bolFiles:[{id:id(201)}]},
          {...stops[1],place:'Prairie Distribution',schedule:'',at:'2026-12-07T18:30:00Z',doneAt:active?null:'2026-12-03T18:00:00Z'}]);
      }
      if(name==='rr_company_billing_status')return reply(billing.filter(b=>req.postDataJSON().p_load_ids.includes(b.load_id)));
      if(name==='rr_lease_settlements')return reply(q.get('status')==='eq.paid'?[]:[{...week,id:id(300),status:'draft'}]);
      if(name==='rr_lease_freight_payments')return reply([receipt]);
      if(name==='rr_lease_week_load_preview')return reply([]);
      if(name==='rr_company_freight_week'){
        assert.deepEqual(req.postDataJSON(),{p_operator_id:driver.id,p_week:week.week_start});
        return reply({...week,status:'paid',driver_name:driver.driver_name,company_name:driver.company_name,eligible:true,
          recorded_payment:{...receipt,status:'paid'},revision:1,source_hash:'a'.repeat(64),schedules:[],extras:[]});
      }
      return false;
    }});
  const {page}=fixture;
  const nav=page.getByRole('navigation',{name:'Company Control',exact:true});
  const tab=name=>nav.getByRole('button',{name,exact:true});
  async function reopen(){
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    await page.goto(new URL('/operator?company=1',page.url()).href,{waitUntil:'domcontentloaded'});
    await tab('Today').waitFor();
    await page.waitForLoadState('networkidle');
  }
  async function snapshot(label){
    await page.waitForLoadState('networkidle');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+' overflow at '+width);
    if(output){
      await mkdir(output,{recursive:true});
      await page.screenshot({path:join(output,'control-'+width+'-'+label+'.png'),fullPage:true});
      await page.screenshot({path:join(output,'control-'+width+'-'+label+'-screen.png')});
    }
  }
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await page.getByRole('button',{name:'Company control',exact:true}).tap();
    const decisions=page.getByTestId('today-issue'),followUp=decisions.filter({hasText:'Check FirstLine receipt'});
    const panel=page.getByRole('region',{name:'Billing',exact:true});
    const back=()=>page.getByRole('button',{name:'Back to overview'}).tap();
    await followUp.waitFor();
    await decisions.filter({hasText:'Temperature conflict'}).waitFor();
    assert.equal(await page.getByRole('button',{name:/^See all \d+$/}).count(),0,'Only one broker conflict and one receipt need attention');
    assert.equal(await decisions.filter({hasText:'Review settlement'}).count(),0);
    await snapshot('today');
    await followUp.tap();
    await panel.getByText('Waiting for FirstLine',{exact:true}).waitFor();
    await panel.getByText('Record delivery evidence',{exact:true}).waitFor();
    assert.match(await panel.innerText(),/INV-8126/);
    await back();
    await tab('Drivers').tap();
    await page.getByTestId('today-driver').filter({hasText:driver.driver_name}).getByText(/9375/).waitFor();
    await snapshot('drivers');
    await tab('Invoices').tap();
    const invoices=page.getByRole('region',{name:'Recent invoices'});
    const rows=invoices.getByTestId('company-invoice');
    await rows.nth(1).waitFor();
    assert.match(await invoices.innerText(),/\$3,550/);
    await snapshot('invoices');
    await invoices.getByRole('button',{name:/^See Received by FirstLine/}).tap();
    assert.equal(await rows.count(),1);
    assert.match(await rows.innerText(),/7314/);
    await rows.tap();
    await page.locator('[data-company-target="billing"]').waitFor();
    await panel.getByText('Received by FirstLine',{exact:true}).waitFor();
    assert.equal(await panel.getByText('Paid',{exact:true}).count(),0);
    await back();
    await rows.filter({hasText:'7314'}).waitFor();
    assert.equal(await rows.count(),1,'Back preserves the invoice filter');
    await tab('Driver pay').tap();
    const prior=page.locator('button[data-pay-driver="'+driver.id+'"][data-pay-week="'+week.week_start+'"]');
    await prior.waitFor();
    assert.match(await prior.innerText(),/\$2,514\.25/);
    await snapshot('pay');
    await prior.tap();
    const statement=page.getByRole('region',{name:'Weekly settlement',exact:true});
    await statement.getByText('$2,514.25',{exact:true}).waitFor();
    assert.equal(await statement.getByRole('button',{name:/paid/i}).count(),0);
    await back();
    await tab('Today').tap();
    await followUp.waitFor();
    const conflict=decisions.filter({hasText:'Temperature conflict'});
    const action=(issue,name)=>issue.locator('xpath=ancestor::*[@data-return][1]').getByRole('button',{name});
    const restore=async()=>{
      const summary=page.locator('details > summary').filter({hasText:/Resolved/i});
      await summary.waitFor();
      const details=summary.locator('..');
      if(await details.getAttribute('open')===null)await summary.tap();
      await details.getByRole('button',{name:/Restore/i}).tap();
    };
    await conflict.waitFor();
    assert.equal(await decisions.count(),2);
    expectedArchive=true;
    await action(conflict,/Mark resolved/i).tap();
    await conflict.waitFor({state:'hidden'});
    assert.equal(archived,true);
    await followUp.waitFor();
    await tab('Drivers').tap();
    await followUp.waitFor();
    assert.equal(await conflict.count(),0,'Resolving a broker alert also clears Drivers');
    await tab('Today').tap();
    await snapshot('resolved');
    await reopen();
    await followUp.waitFor();
    assert.equal(await conflict.count(),0,'Broker resolution survives a fresh office visit');
    expectedArchive=false;
    await restore();
    await conflict.waitFor();
    assert.equal(archived,false);
    assert.equal(expectedArchive,null);
    await action(followUp,/Hide for me/i).tap();
    await followUp.waitFor({state:'hidden'});
    await conflict.waitFor();
    await tab('Invoices').tap();
    await rows.filter({hasText:'8126'}).getByText('Waiting for FirstLine',{exact:true}).waitFor();
    await tab('Today').tap();
    await conflict.waitFor();
    assert.equal(await followUp.count(),0,'Hiding the reminder persists without changing billing');
    await reopen();
    await conflict.waitFor();
    assert.equal(await followUp.count(),0,'Local reminder is still hidden after reopening');
    await restore();
    await followUp.waitFor();
    assert.equal(await decisions.count(),2);

    // A second instruction on the same shipment must survive individual resolution.
    withTracking=true;
    await reopen();
    await conflict.waitFor();
    const review=page.locator('summary').filter({hasText:'Review 2 notes'});
    await review.tap();
    const notes=review.locator('..');
    await notes.getByText(tracking.quote,{exact:true}).waitFor();
    let confirmation;
    page.once('dialog',async dialog=>{confirmation=dialog.message();await dialog.dismiss();});
    await notes.getByRole('button',{name:'Archive all 2 notes'}).tap();
    assert.match(confirmation,/Archive all 2 .*#9375/);
    assert.deepEqual(writes,[],'Cancelling bulk archive must not send a change');
    assert.equal(archived,false);
    await review.tap();
    expectedArchive=true;
    await action(conflict,/Mark resolved/i).tap();
    await decisions.filter({hasText:'Tracking'}).waitFor();
    assert.equal(await conflict.count(),0);
    assert.equal(archived,true);
    await followUp.waitFor();
    assert.equal(await decisions.count(),2);
    assert.deepEqual(writes,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
    console.log('Passed Company Control overview, invoice filters and paid-week navigation at '+width+'px');
  }catch(error){console.error(await page.locator('body').innerText(),writes);throw error;}
  finally{await fixture.context.close();}
}
const browser=process.env.TEST_BROWSER==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{for(const width of [390,320,840])await scenario(browser,width);}finally{await browser.close();}
