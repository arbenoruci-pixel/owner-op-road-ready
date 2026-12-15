// Synthetic Company Control requests only. visit() blocks remote traffic and service workers.
import assert from 'node:assert/strict';
import {visit} from './browser-arrival-email.mjs';
import {companyRead} from './company-read-fixture.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const driverId=id(21),driverName='Maya Flores',companyName='Fixture Relay';
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// The server parser has its own workbook tests. Here the upload body is an opaque test marker.
const workbook=Buffer.from('PK\x03\x04synthetic-relay-week-no-real-payroll');
const reads=new Set(['rr_company_freight_week','rr_lease_open_driver_workspace','rr_company_office_operators',
  'rr_company_my_offices','rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status',
  'rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads',
  'rr_driver_detention_stops','rr_lease_driver_weekly_cost_rates','rr_driver_stop_mail_receipts','rr_lease_driver_route']);

function preview(recoveryCents){
  return {status:'preview',invoiceId:'RLY-FIXTURE-1001',periodStart:'2026-11-29',periodEnd:'2026-12-05',
    driverName,companyName,payDate:'2026-12-10',completedCount:3,tripCount:1,singleCount:1,tonuCount:1,
    grossCents:300000,baseCents:260000,fuelCents:29000,tonuCents:10000,otherCents:1000,
    feeBps:800,feeCents:24000,insuranceCents:30000,eldCents:0,recoveryCents,recoveryOpeningCents:recoveryCents,
    recoveryRemainingCents:0,recoveryInvoiceId:recoveryCents?'RLY-FIXTURE-1000':null,netCents:246000-recoveryCents,
    stamp:'a'.repeat(64),items:[
      {type:'trip',id:'TRIP-1001',date:'2026-12-01',route:'ORD1 → MKE1 → MSP1',baseCents:180000,
        fuelCents:20000,tonuCents:0,otherCents:0,grossCents:200000,loads:[
          {id:'LEG-101',route:'ORD1 → MKE1',date:'2026-11-30',grossCents:80000},
          {id:'LEG-102',route:'MKE1 → MSP1',date:'2026-12-01',grossCents:120000}]},
      {type:'single',id:'SINGLE-2001',date:'2026-12-03',route:'MSP1 → ORD1',baseCents:80000,
        fuelCents:9000,tonuCents:0,otherCents:1000,grossCents:90000,loads:[]},
      {type:'tonu',id:'TONU-3001',date:'2026-12-05',route:'ORD1 → IND1',baseCents:0,
        fuelCents:0,tonuCents:10000,otherCents:0,grossCents:10000,loads:[]},
    ]};
}

async function run(browser,width,{admin=false,recoveryCents=0}={}){
  const owner=id(admin?91:11),report=preview(recoveryCents),calls=[],unexpected=[];
  const operators=[
    {id:id(12),workspace_kind:'carrier',carrier_user_id:owner,driver_name:'Fixture owner',company_name:'Fixture office'},
    {id:driverId,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(71),driver_name:driverName,company_name:companyName},
  ];
  const prior={id:id(101),operator_id:driverId,category:'other',is_current:true,is_ready:true,revision:1,
    file_name:'older.pdf',slot_key:'relay.statement.rly-fixture-1000',mime_type:'application/pdf',
    title:'Nov 22–28, 2026 · $1,800.00 gross',issued_on:'2026-12-03'};
  const wallet=[prior];
  let opened=false;
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'carrier',intercept:async({req,url,route})=>{
    const name=url.pathname.split('/').pop(),q=url.searchParams;
    const reply=async(json,headers={})=>{await route.fulfill({json,headers});return true;};
    if(req.method()==='OPTIONS')return false;
    const read=companyRead(req,url,{operatorId:driverId,owner:!admin});
    if(read)return reply(read);
    if(url.origin===origin&&url.pathname==='/api/operator/imports/relay-week'){
      assert.ok(!admin&&opened);
      assert.equal(req.method(),'POST');
      assert.equal(q.get('operatorId'),driverId);
      assert.match(req.headers().authorization||'',/^Bearer /);
      const action=q.get('action');
      assert.equal(action,calls.length===0?'preview':'save');
      calls.push(action);
      const headers=req.headers();
      assert.equal(headers['content-type'],'application/octet-stream');
      if(action==='preview'){
        assert.equal(headers['x-relay-confirmed'],undefined);
        return reply(report);
      }
      assert.equal(headers['x-relay-stamp'],report.stamp);
      assert.equal(headers['x-relay-confirmed'],'yes');
      assert.equal(headers['x-relay-recovery'],recoveryCents?'yes':'no');
      wallet.push({...prior,id:id(102),file_name:'report.pdf',slot_key:'relay.statement.rly-fixture-1001',
        title:'Nov 29–Dec 5, 2026 · $3,000.00 gross'}, {...prior,id:id(103),file_name:'draft.pdf',
        slot_key:'settlement.2026-12-05.rly-fixture-1001',title:'Draft | Nov 29–Dec 5, 2026 · '+(recoveryCents?'$2,335.00':'$2,460.00')+' net'});
      return reply({status:'saved',draftId:id(103),reportId:id(102)});
    }
    if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.includes('/rpc/')&&reads.has(name))){
      unexpected.push(req.method()+' '+url.pathname);
      await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace'&&!admin)return reply(operators);
    if(!opened)return false;
    if(name==='rr_company_my_offices')return reply([{owner_id:owner,role:admin?'admin':'owner'}]);
    if(name==='rr_company_office_operators')return reply(operators);
    if(name==='rr_company_freight_week'){
      const {p_operator_id,p_week}=req.postDataJSON();
      assert.ok(!admin);
      assert.equal(p_operator_id,driverId);
      return reply({operator_id:driverId,week_start:p_week,source_hash:'b'.repeat(64),revision:0,eligible:false,schedules:[],extras:[]});
    }
    if(['rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status'].includes(name))return reply([]);
    if(name==='rr_lease_loads')return reply([],{'access-control-expose-headers':'Content-Range','content-range':'*/0'});
    if(['rr_lease_settlements','rr_lease_freight_payments'].includes(name)&&q.get('operator_id')?.startsWith('in.')){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),'in.('+operators.map(o=>o.id).join(',')+')');
      assert.equal(q.get('select'),name==='rr_lease_settlements'?
        'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents':'operator_id,week_start,paid_at,payment_amount_cents');
      assert.equal(q.get('status'),null);
      assert.equal(q.get('limit'),'100');
      return reply([]);
    }
    if(['rr_lease_settlements','rr_lease_settlement_totals','rr_lease_wallet_documents','rr_lease_adjustments','rr_lease_freight_payments'].includes(name)){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),'eq.'+driverId);
      return reply(name==='rr_lease_wallet_documents'&&q.get('category')==='eq.other'?wallet:[]);
    }
    return false;
  }});
  const {page}=fixture;
  const button=name=>page.getByRole('button',{name,exact:true});
  const fits=async()=>{
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,'Relay settlement overflows by '+overflow+'px at '+width+'px');
  };
  try{
    opened=true;
    if(admin)await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    else{
      await page.getByLabel('Profile',{exact:true}).tap();
      await button('Company control').tap();
    }
    await page.getByRole('heading',{name:/My drivers/i}).waitFor();
    await page.getByTestId('today-driver').filter({hasText:driverName}).tap();
    await button('Settlements').tap();
    await page.locator('button[data-unread]').filter({hasText:'Nov 22'}).waitFor();
    const start=button('Import Amazon');
    await fits();
    assert.deepEqual(calls,[]);
    if(admin){
      assert.equal(await start.count(),0,'Only the carrier owner can import Amazon reports');
    }else{
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),start.tap()]);
      assert.ok(await picker.element().evaluate(el=>el.matches('input[type=file][accept*="xlsx"]')));
      await picker.setFiles({name:'Fixture-Relay.xlsx',mimeType:mime,buffer:workbook});
      await button('Review & save to Pay').tap();
      const generate=button('Save to driver Pay');
      await generate.waitFor();
      await page.getByText(recoveryCents?'$2,335.00':'$2,460.00',{exact:true}).first().waitFor();
      const panel=page.getByRole('region',{name:'Amazon Relay import'});
      const detail=await panel.innerText();
      for(const value of [report.invoiceId,'3 completed loads','1 paired trip · 2 loads','1 single load','1 canceled (TONU)','$3,000.00','$290.00','8%','−$240.00','−$300.00','Dec 10, 2026'])
        assert.ok(detail.includes(value),'Missing '+value);
      assert.equal(detail.includes('Duplicate payment recovery'),!!recoveryCents);
      if(recoveryCents)assert.ok(detail.includes('−$125.00')&&detail.includes(report.recoveryInvoiceId));
      await panel.getByText(/Load breakdown/).tap();
      for(const value of ['TRIP-1001','LEG-101','LEG-102','SINGLE-2001','TONU-3001'])
        assert.ok((await panel.innerText()).includes(value),'Missing '+value);
      assert.deepEqual(calls,['preview']);
      await fits();
      const boxes=panel.getByRole('checkbox');
      assert.equal(await boxes.count(),recoveryCents?2:1);
      assert.ok(await generate.isDisabled());
      for(const box of await boxes.all()){
        assert.equal(await box.isChecked(),false);
        assert.ok(await generate.isDisabled());
        await box.check();
      }
      assert.ok(await generate.isEnabled());
      assert.deepEqual(calls,['preview'],'Confirmations alone never save a draft');
      await generate.evaluate(el=>{el.click();el.click();});
      await panel.getByRole('status').filter({hasText:'Draft saved · '+driverName}).waitFor();
      await button('Open settlement PDF').waitFor();
      await button('Open Amazon report').waitFor();
      await page.locator('button[data-unread]').filter({hasText:'Nov 29'}).waitFor();
      assert.equal(await generate.count(),0);
      await fits();
      assert.deepEqual(calls,['preview','save'],'Double tap must create a single draft');
    }
    assert.deepEqual(unexpected,[]);
    fixture.check();
    console.log('PASS Amazon Relay import',admin?'admin excluded':recoveryCents?'recovery reviewed':'standard',width+'px');
  }catch(error){
    console.error(await page.locator('body').innerText(),{calls,unexpected});
    throw error;
  }finally{await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await run(browser,320,{recoveryCents:12500});
  await run(browser,390);
  await run(browser,320,{admin:true});
}finally{await browser.close();}
