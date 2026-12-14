// Local mobile build only. Drafts, driver delivery and Outlook stay in this test process.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),driver=id(22),week='2026-11-23',day='2026-11-24';
const operators=[
  {id:id(12),workspace_kind:'carrier',carrier_user_id:owner,company_name:'Fixture office',driver_name:'Fixture owner'},
  {id:driver,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(71),company_name:'Fixture Freight',driver_name:'Owen Reed'},
];
const load={id:id(303),operator_id:driver,load_type:'FREIGHT',load_number:'7041',broker_name:'Example brokerage',
  billing_channel:'FIRSTLINE_FACTORED',status:'closed',actual_delivery_date:day,delivery_date:day,
  pickup_at:'2026-11-23T18:00:00Z',pickup_timezone:'America/Chicago',pickup_address:'Chicago, IL',delivery_address:'Madison, WI',
  gross_cents:321001,share_bps:9200,pod_complete:true,updated_at:'2026-11-24T19:00:00Z'};
const charge={kind:'drug_test',description:'Lab fee',reference:'LAB-094',amount_cents:5705};
const reads=new Set(['rr_lease_open_driver_workspace','rr_company_office_operators','rr_company_my_offices',
  'rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status','rr_driver_notices',
  'rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads','rr_driver_detention_stops',
  'rr_lease_driver_weekly_cost_rates','rr_driver_stop_mail_receipts','rr_lease_driver_route']);
function snapshot(start){
  const include=start===week;
  return {operator_id:driver,driver_name:'Owen Reed',company_name:'Fixture Freight',eligible:true,status:'draft',
    week_start:start,settlement_id:id(41),revision:0,source_hash:'a'.repeat(64),saved_hash:null,
    schedules:[{kind:'insurance',weekly_cents:27500,paid_by:'carrier'},{kind:'eld',weekly_cents:1250,paid_by:'carrier'}],
    extras:[],loads:include?[load]:[],
    receipts:include?[{id:id(51),operator_id:driver,issued_on:day,is_ready:true,is_current:true,sha256:'b'.repeat(64)}]:[],
    ledger:include?[{id:id(61),operator_id:driver,settlement_id:id(41),entry_type:'FUEL',status:'POSTED',paid_by:'carrier',
      amount_cents:-22053,driver_effect_cents:-22053,source_wallet_document_id:id(51),source_reference:'mudflap:fixture-01',
      purchased_on:day,description:'Diesel receipt 01'}]:[]};
}

async function run(browser,width){
  const requested=[],saves=[],sends=[],unexpected=[];
  const email='owen@example.com',retry=width===320,driverId=id(71);
  const expected={operatorId:driver,week,revision:1,sourceHash:'c'.repeat(64),driverId,email,netCents:237488};
  let opened=false,record=snapshot(week),status='ready';
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'carrier',intercept:async({req,url,route})=>{
    const name=url.pathname.split('/').pop(),q=url.searchParams;
    async function reply(json,headers={}){await route.fulfill({json,headers});return true;}
    if(req.method()==='OPTIONS')return false;
    if(name==='rr_lease_freight_payments'){
      assert.equal(req.method(),'GET');
      assert.ok(q.get('operator_id')&&!q.get('operator_id').includes(id(90)));
      return reply([]);
    }
    if(['rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status',
      'rr_lease_week_load_preview','rr_lease_week_work_index'].includes(name))return reply([]);
    if(name==='rr_company_week_delivery'||name==='rr-settlement-send'){
      assert.ok(opened);
      assert.equal(record.revision,1,'Only saved weekly records have a delivery status');
      assert.equal(req.method(),'POST');
      assert.match(req.headers().authorization||'',/^Bearer /);
      if(name==='rr_company_week_delivery'){
        assert.equal(url.pathname,'/rest/v1/rpc/rr_company_week_delivery');
        assert.deepEqual(req.postDataJSON(),{p_operator_id:driver,p_week:week});
        const published=status!=='ready',date='2026-12-02T16:00:00Z';
        return reply({operator_id:driver,week_start:week,source_hash:record.source_hash,revision:record.revision,driver_id:driverId,
          driver_name:'Owen Reed',email,status,document_id:published?id(91):null,published_at:published?date:null,
          accepted_at:status==='accepted'?date:null,sent_revision:published?record.revision:null});
      }
      assert.equal(url.pathname,'/functions/v1/rr-settlement-send');
      sends.push(req.postDataJSON());
      assert.deepEqual(sends.at(-1),expected,'Send the saved selection only, never client-supplied files or messages');
      status=retry&&sends.length===1?'retry':'accepted';
      return reply({status});
    }
    if(name==='rr_company_freight_week'||name==='rr_company_save_freight_week'){
      assert.ok(opened);
      assert.equal(req.method(),'POST');
      assert.match(req.headers().authorization||'',/^Bearer /);
      const args=req.postDataJSON();
      assert.equal(args.p_operator_id,driver);
      if(name==='rr_company_freight_week'){
        requested.push(args.p_week);
        return reply(args.p_week===week?record:snapshot(args.p_week));
      }
      saves.push(args);
      const hash='c'.repeat(64);
      record={...record,revision:1,source_hash:hash,saved_hash:hash,extras:args.p_extras,
        schedules:record.schedules.map(x=>x.kind==='insurance'&&args.p_insurance_cents!=null?{...x,weekly_cents:args.p_insurance_cents}:x)};
      return reply(record);
    }
    if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.includes('/rpc/')&&reads.has(name))){
      unexpected.push(req.method()+' '+url.pathname);
      await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply(operators);
    if(!opened)return false;
    if(['rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status'].includes(name))return reply([]);
    if(name==='rr_lease_loads'){
      const rows=q.get('operator_id')?.includes(driver)&&(!q.has('status')||q.get('status').includes('closed'))?[load]:[];
      return reply(rows,{'access-control-expose-headers':'Content-Range','content-range':rows.length?'0-0/1':'*/0'});
    }
    return false;
  }});
  const {page}=fixture;
  const panel=page.getByRole('region',{name:'Weekly settlement',exact:true});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const line=value=>panel.getByText(value,{exact:true}).first();
  const date=panel.getByLabel('Choose a day in the settlement week');
  const generate=button('Generate settlement');
  async function capture(step){
    const folder=process.env.COMPANY_SCREENSHOTS;
    if(!folder)return;
    await mkdir(folder,{recursive:true});
    // The fixed tab bar otherwise covers rows in a stitched, full-height panel capture.
    await panel.screenshot({path:join(folder,'freight-'+width+'-'+step+'.png'),
      style:'nav[data-operator-navigation]{visibility:hidden!important}'});
  }
  async function fits(){
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,'Settlement view overflows at '+width+'px by '+overflow+'px');
  }
  try{
    await page.clock.setFixedTime(new Date('2026-12-02T16:00:00Z'));
    opened=true;
    await page.getByLabel('Profile',{exact:true}).tap();
    await page.getByRole('button',{name:/^Company control$/i}).tap();
    await page.getByTestId('today-driver').filter({hasText:'Owen Reed'}).tap();
    await page.getByRole('button',{name:/Load #7041/}).waitFor();
    assert.deepEqual(requested,[]);
    await page.getByRole('button',{name:/^Settlements\b/i}).tap();
    await line('No deliveries or fuel recorded for this week.').waitFor();
    assert.equal(await date.inputValue(),'2026-11-30');
    await button('Last week').tap();
    // $3,210.01 less $256.80, $220.53, $275.00 and $12.50.
    await line('$2,445.18').waitFor();
    assert.equal(await date.inputValue(),week);
    assert.equal(await button('Last week').getAttribute('aria-pressed'),'true');
    await fits();
    await capture('estimate');
    await button('Previous week').tap();
    await line('No deliveries or fuel recorded for this week.').waitFor();
    assert.equal(await date.inputValue(),'2026-11-16');
    assert.ok(await generate.isDisabled(),'A week without activity cannot generate a settlement');
    await button('Next week').tap();
    await line('$2,445.18').waitFor();
    await button('This week').tap();
    await line('No deliveries or fuel recorded for this week.').waitFor();
    assert.equal(await date.inputValue(),'2026-11-30');
    assert.ok(await button('Next week').isDisabled());
    await button('Last week').tap();
    await line('$2,445.18').waitFor();
    assert.deepEqual(requested,['2026-11-30',week,'2026-11-16',week,'2026-11-30',week]);
    const dialog=page.getByRole('dialog');
    async function generatePdf(firstSave=false){
      const reads=requested.length;
      await generate.evaluate(node=>{node.click();node.click();});
      await dialog.getByRole('img',{name:/Page 1 of \d+/}).waitFor();
      await dialog.getByRole('button',{name:'Close',exact:true}).tap();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(requested.slice(reads),firstSave?[week,week]:[week],'Recheck once before generation and once after any save');
      assert.deepEqual(sends,[]);
    }
    if(width===375){
      await generatePdf(true);
      assert.deepEqual(saves,[{p_operator_id:driver,p_week:week,p_revision:0,p_source_hash:'a'.repeat(64),
        p_extras:[],p_insurance_cents:null,p_eld_cents:null}]);
      await line('$2,445.18').waitFor();
      await generatePdf();
      assert.equal(saves.length,1);
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('Passed generation, checked save and duplicate prevention at '+width+'px');
      return;
    }
    // Sunday 11:59:59 PM Chicago, then Monday midnight on the same page.
    await page.clock.setFixedTime(new Date('2026-11-30T05:59:59Z'));
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await panel.getByText(/Preview only until Monday/).waitFor();
    await generatePdf();
    assert.deepEqual(saves,[],'Generating an open week only previews it');
    await page.clock.setFixedTime(new Date('2026-11-30T06:00:00Z'));
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await panel.getByText(/Accounting closed Monday/).waitFor();
    assert.equal(await button('Last week').getAttribute('aria-pressed'),'true');
    await panel.getByText('View load and fuel details',{exact:true}).tap();
    for(const [name,cost,detail] of [['Carrier fee','−$256.80','Carrier fee · 8%'],['Fuel','−$220.53','Diesel receipt 01']]){
      const row=panel.locator('summary').filter({hasText:new RegExp('^'+name)});
      assert.ok((await row.innerText()).includes(cost));
      await row.tap();
      await panel.getByText(detail,{exact:false}).first().waitFor();
    }
    await button('+ Add item').tap();
    await panel.getByLabel('Item type').selectOption('drug_test');
    await panel.getByLabel('Reason',{exact:true}).fill(charge.description);
    await panel.getByLabel('Amount ($)',{exact:true}).fill('57.05');
    await panel.getByLabel('Invoice / transaction reference',{exact:true}).fill(charge.reference);
    await fits();
    await capture('add');
    await button('Add to draft').tap();
    await line('$2,388.13').waitFor();
    await button('Edit weekly costs').tap();
    const insurance=panel.getByLabel(/^Insurance .*per week/);
    assert.equal(await insurance.inputValue(),'275.00');
    await insurance.fill('288.25');
    await button('Apply costs').tap();
    await line('$2,374.88').waitFor();
    assert.equal(await button('Preview check & statement').count(),0);
    assert.ok(await generate.isDisabled(),'Review unsaved edits first');
    assert.equal(await button('Send to driver').count(),0);
    assert.deepEqual(saves,[]);
    await capture('edits');
    await button('Save draft').tap();
    await line('Draft saved · No payment issued').waitFor();
    assert.deepEqual(saves,[{p_operator_id:driver,p_week:week,p_revision:0,p_source_hash:'a'.repeat(64),
      p_extras:[charge],p_insurance_cents:28825,p_eld_cents:null}]);
    await button('Refresh').tap();
    await line('$2,374.88').waitFor();
    await line(charge.reference).waitFor();
    await fits();
    await generatePdf();
    assert.equal(saves.length,1,'Generating a saved draft must not create a second revision');
    const beforePreview=requested.length;
    await button('Preview check & statement').tap();
    await dialog.getByRole('img',{name:/Page 1 of \d+/}).waitFor();
    await dialog.getByText('Weekly-Settlement-2026-11-23-Fixture-Freight.pdf',{exact:true}).waitFor();
    assert.deepEqual(requested.slice(beforePreview),[week],'Preview must recheck saved amounts');
    assert.equal(await dialog.getByRole('link',{name:'Download'}).count(),0);
    assert.equal(await dialog.getByRole('button',{name:/Share|AI Scan/}).count(),0);
    await fits();
    await dialog.getByRole('button',{name:'Close',exact:true}).tap();
    await dialog.waitFor({state:'hidden'});
    await button('Send to driver').tap();
    await panel.getByText(email,{exact:false}).first().waitFor();
    await fits();
    await capture('confirm');
    await button('Cancel').tap();
    await button('Send to driver').tap();
    assert.deepEqual(sends,[],'Save, preview and cancel never send');
    const confirm=button('Send to app & email');
    await confirm.waitFor();
    // Repeated taps in one task must be guarded even before React paints a busy state.
    await confirm.evaluate(node=>{node.click();node.click();});
    if(retry){
      await button('Retry email').waitFor();
      await panel.getByText(/In app/i).first().waitFor();
      assert.deepEqual(sends,[expected]);
      await button('Retry email').tap();
      assert.equal(sends.length,1);
      await button('Retry email only').tap();
    }
    const delivered=async()=>{
      await panel.getByText(/Email accepted/i).first().waitFor();
      await panel.getByText(/In app/i).first().waitFor();
      assert.equal(await button('Send to driver').count(),0);
      assert.equal(await button('Retry email').count(),0);
      assert.deepEqual(sends,retry?[expected,expected]:[expected]);
      await fits();
    };
    await delivered();
    await capture('sent');
    await button('Refresh').tap();
    await line(charge.reference).waitFor();
    await delivered();
    assert.equal(saves.length,1);
    assert.deepEqual(unexpected,[]);
    fixture.check();
    console.log('Passed weekly freight settlement, draft preview, app delivery, email and duplicate protection at '+width+'px');
  }catch(error){
    console.error(await page.locator('body').innerText(),{requested,saves,unexpected});throw error;
  }finally{await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{for(const width of [390,320,375])await run(browser,width);}finally{await browser.close();}
