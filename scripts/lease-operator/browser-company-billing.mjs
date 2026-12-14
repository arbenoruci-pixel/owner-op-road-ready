// visit() creates a synthetic account, blocks workers and intercepts external traffic.
// Only the in-memory fixture below can save billing changes.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const output=process.env.COMPANY_SCREENSHOTS;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const ago=minutes=>new Date(Date.now()-minutes*60000).toISOString();
const completed=id(501),active=id(502),proof=id(601),invoice='INV-7314';
const office={id:id(12),carrier_user_id:id(11),workspace_kind:'carrier',company_name:'Fixture office',driver_name:'Fixture owner'};
const driver={id:id(2),carrier_user_id:id(11),workspace_kind:'leased',driver_user_id:id(1),company_name:'Prairie Transport',driver_name:'Fixture driver'};
const loads=[active,completed].map(key=>({
  id:key,operator_id:driver.id,load_number:key===completed?'7314':'7826',broker_name:'Lakeview Freight',gross_cents:92500,
  status:key===completed?'delivered':'picked_up',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',
  steps:[],updated_at:ago(45),pickup_at:ago(key===completed?1900:90),delivery_at:ago(key===completed?1600:-200),
  pickup_address:'12 Main St, Chicago, IL 60601',delivery_address:'45 State St, Madison, WI 53703',
  pickup_timezone:'America/Chicago',delivery_timezone:'America/Chicago',broker_rules:{tripMileage:{loaded:150}},
  final_pod_id:key===completed?proof:null,pod_received_at:key===completed?ago(1595):null,
}));
const pod={id:proof,load_id:completed,kind:'pod',file_name:'signed.pdf',is_ready:true,is_current:true,operator_visible:true};
const draft={load_id:completed,load_number:'7314',driver_name:driver.driver_name,broker_name:loads[1].broker_name,
  draft_id:'D-7314',gross_cents:92500,status:'ready',invoice_number:null,deliveries:{total:1,covered:[{delivery:1,document_id:proof}]},
  notifications:[{document_id:proof,file_name:pod.file_name,status:'accepted',review_status:'APPROVED',verified_for_billing:true}]};
const empty=load_id=>({load_id,status:'none',revision:0,invoice_number:null,invoiced_at:null,paid_at:null,source:'none',can_edit:load_id===completed});
const readOnly=new Set(['rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites','rr_lease_open_driver_workspace',
  'rr_lease_pod_invoice_drafts','rr_lease_driver_route','rr_company_invoice_request_status','rr_company_billing_status',
  'rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_driver_stop_mail_receipts',
  'rr_lease_pod_correction_loads','rr_driver_detention_stops','rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status',
  'rr_company_broker_mail_routes','rr_pickup_mail_status','rr_pickup_attachments']);

async function scenario(browser,width){
  let billing=empty(completed),rejectOnce=false,hold=null,reads=0;
  const writes=[],deliveryWrites=[],unexpected=[];
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'carrier'});
  const {page,stops}=fixture;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop(),params=url.searchParams;
    if(req.method()==='OPTIONS')return route.fallback();
    const reply=json=>route.fulfill({json});
    if(name==='rr_company_confirm_delivery'){
      const body=req.postDataJSON();
      assert.equal(req.method(),'POST');
      assert.equal(billing.canConfirmDelivery,true);
      assert.equal(body.p_load_id,completed);
      assert.equal(body.p_revision,billing.revision);
      deliveryWrites.push(body);
      if(rejectOnce){rejectOnce=false;return reply(false);}
      // Evidence is appended to the same submission. Payment and billing revision stay unchanged.
      billing={...billing,firstlineDelivery:body.p_outcome,canConfirmDelivery:body.p_outcome==='failed'};
      return reply(true);
    }
    if(name==='rr_company_mark_billing'){
      assert.equal(req.method(),'POST');
      assert.match(req.headers().authorization||'',/^Bearer /);
      const body=req.postDataJSON(),{p_status:status,p_invoice_number:number}=body;
      writes.push(status);
      assert.equal(body.p_load_id,completed);
      assert.equal(body.p_revision,billing.revision);
      assert.ok(['none','invoiced','paid'].includes(status));
      if(status==='invoiced'&&billing.status==='none')assert.equal(number,invoice);
      if(hold)await hold.promise;
      if(rejectOnce){
        rejectOnce=false;
        return route.fulfill({status:409,json:{code:'40001',message:'Billing status changed. Refresh and try again.'}});
      }
      billing={...billing,status,revision:billing.revision+1,source:'manual',
        invoice_number:status==='none'?null:number||billing.invoice_number,
        invoiced_at:status==='none'?null:billing.invoiced_at||ago(15),paid_at:status==='paid'?ago(1):null};
      return reply(billing);
    }
    if(!['GET','HEAD'].includes(req.method())&&!readOnly.has(name)){
      unexpected.push(req.method()+' '+url.pathname);
      return route.abort();
    }
    if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
    if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
    if(name==='rr_company_broker_mail_routes')return reply({watchEnabled:false,brokerEmail:null,settings:{},stale:false});
    if(name==='rr_pickup_mail_status')return reply({status:'none'});
    if(name==='rr_pickup_attachments')return reply([]);
    if(name==='rr_company_billing_status'){
      const {p_load_ids:ids}=req.postDataJSON();
      assert.ok(ids.length&&ids.every(key=>[active,completed].includes(key)));
      reads++;
      return reply(ids.map(key=>key===completed?billing:empty(key)));
    }
    if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply([office,driver]);
    if(name==='rr_company_pending_admin_invites'||name==='rr_lease_settlements')return reply([]);
    if(name==='rr_lease_freight_payments'){
      // Today checks driver payments separately from invoice billing on every deep link.
      assert.equal(req.method(),'GET');
      assert.ok(params.get('operator_id')?.includes(driver.id));
      return reply([]);
    }
    if(name==='rr_lease_loads'){
      const rows=loads.filter(row=>['operator_id','id','status'].every(k=>!params.has(k)||params.get(k).includes(row[k])));
      return route.fulfill({json:req.headers().accept?.includes('vnd.pgrst.object')?rows[0]:rows,
        headers:{'content-range':rows.length?'0-'+(rows.length-1)+'/'+rows.length:'*/0'}});
    }
    if(name==='rr_lease_documents')return reply(params.get('load_id')?.includes(completed)?[pod]:[]);
    if(name==='rr_lease_pod_invoice_drafts')return reply([draft]);
    if(name==='rr_company_invoice_request_status')return reply(billing.status==='none'?'accepted':'invoiced');
    if(name==='rr_lease_driver_route'){
      const done=req.postDataJSON().p_load_id===completed;
      return reply([{...stops[0],doneAt:ago(120),bolFiles:[]},{...stops[1],doneAt:done?ago(90):null,
        pods:done?[{id:proof,name:pod.file_name,original:true,rejected:false}]:[]}]);
    }
    return route.fallback();
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const row=page.getByRole('button',{name:/Load #7314\b/});
  const panel=page.getByRole('region',{name:'Billing',exact:true});
  const chip=label=>panel.getByText(label,{exact:true}).first();
  const back=()=>page.getByRole('button',{name:/All loads/}).tap();
  async function snapshot(label){
    await page.waitForLoadState('networkidle');
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow on '+label+' at '+width+'px');
    if(!output)return;
    await mkdir(output,{recursive:true});
    await page.screenshot({path:join(output,'billing-'+width+'-'+label+'.png'),fullPage:true});
  }
  async function checkList(label){
    await row.getByText('Completed',{exact:true}).waitFor();
    const other=page.getByRole('button',{name:/Load #7826\b/});
    await other.getByText('Active',{exact:true}).waitFor();
    if(label){
      await row.getByText(label,{exact:true}).waitFor();
      assert.doesNotMatch(await row.innerText(),/INV-7314|sent to factor/i);
    }
    await snapshot(label||'initial');
    assert.doesNotMatch(await other.innerText(),/\b(Invoiced|Paid)\b|INV-7314/i);
    if(!label)assert.doesNotMatch(await row.innerText(),/\b(Invoiced|Paid)\b/i);
    if(label==='Paid'){
      assert.equal(await row.getByText('Invoiced',{exact:true}).count(),0);
      assert.ok(await row.getByText('Paid',{exact:true}).evaluate(el=>{
        const style=getComputedStyle(el);
        return [style.color,style.backgroundColor].some(color=>{
          const [r,g,b,a=1]=(color.match(/[.\d]+/g)||[]).map(Number);
          return a>0&&g>r&&g>b;
        });
      }),'Paid has a visibly green badge');
    }
  }
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await button('Company control').tap();
    await page.getByTestId('today-driver').filter({hasText:driver.driver_name}).tap();
    await checkList(null);
    await row.tap();
    await button('Mark invoiced').waitFor();
    assert.equal(await button('Mark paid').count(),0,'An office request cannot stand in for a sent invoice');
    await button('Mark invoiced').tap();
    await button('Cancel').tap();
    assert.deepEqual(writes,[]);
    await button('Mark invoiced').tap();
    const number=panel.getByLabel(/invoice number/i);
    assert.equal(await number.inputValue(),'NEX-7314');
    await number.fill('#invalid reference');
    assert.equal(await button('Confirm invoiced').isDisabled(),true);
    await number.fill(invoice);
    await snapshot('confirm-invoice');
    hold=Promise.withResolvers();
    const confirm=button('Confirm invoiced');
    await confirm.scrollIntoViewIfNeeded();
    const bounds=await confirm.boundingBox();
    await Promise.all([page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/rr_company_mark_billing')),confirm.tap()]);
    await page.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    hold.resolve();hold=null;
    await button('Mark paid').waitFor();
    await chip('Invoiced').waitFor();
    assert.match(await panel.innerText(),/INV-7314/);
    assert.deepEqual(writes,['invoiced']);
    await back();await checkList('Invoiced');
    await button('Back to overview').tap();
    const summary=page.getByTestId('today-driver').filter({hasText:driver.driver_name});
    await summary.getByText('Active',{exact:true}).waitFor();
    assert.match(await summary.innerText(),/7826/);
    assert.doesNotMatch(await summary.innerText(),/7314|invoiced|paid/i);
    assert.equal(await button('Invoiced').count(),0);
    await summary.tap();
    await checkList('Invoiced');
    await row.tap();await button('Mark paid').tap();await button('Cancel').tap();
    assert.deepEqual(writes,['invoiced']);
    if(width===320){
      rejectOnce=true;
      await button('Mark paid').tap();await button('Confirm paid').tap();
      await panel.getByRole('alert').waitFor();
      assert.equal(await chip('Paid').count(),0,'A rejected save cannot show a successful payment');
      await back();await checkList('Invoiced');await row.tap();
    }
    await button('Mark paid').tap();await snapshot('confirm-paid');await button('Confirm paid').tap();
    await chip('Paid').waitFor();await snapshot('paid-detail');
    await back();await checkList('Paid');
    const before=reads;
    await page.goto(origin+'/operator?company=1&invoiceLoad='+completed,{waitUntil:'domcontentloaded'});
    await chip('Paid').waitFor();
    assert.ok(reads>before,'Reopening the load must read the stored payment status');
    assert.equal(await button('Request invoice').count(),0);
    assert.deepEqual(writes,width===320?['invoiced','paid','paid']:['invoiced','paid']);
    for(const [action,label] of [['Undo payment','Invoiced'],['Undo invoice','Not invoiced']]){
      await panel.getByText('Correct status',{exact:true}).tap();
      await button(action).tap();await button('Confirm correction').tap();
      await chip(label).waitFor();
    }
    assert.deepEqual(writes.slice(-2),['invoiced','none']);
    await back();await checkList(null);
    const saved=writes.length;
    billing={...billing,status:'invoiced',invoice_number:invoice,source:'outlook',can_edit:false,
      invoiced_at:ago(10),firstlineDelivery:'pending',canConfirmDelivery:false};
    const openBilling=async label=>{
      await page.goto(origin+'/operator?company=1&invoiceLoad='+completed,{waitUntil:'domcontentloaded'});
      await chip(label).waitFor();
    };
    const evidence=panel.getByText('Record delivery evidence',{exact:true});
    const result=panel.getByRole('combobox',{name:'FirstLine delivery result'});
    const ref=panel.getByRole('textbox',{name:'Delivery evidence reference'});
    const save=button('Save delivery evidence');
    await openBilling('Waiting for FirstLine');
    assert.equal(await chip('Waiting for FirstLine').getAttribute('data-status'),'pending');
    assert.equal(await evidence.count(),0,'Read-only accounts have no evidence controls');
    assert.equal(await panel.getByRole('link',{name:'Check office email replies',exact:true}).getAttribute('href'),'https://outlook.live.com/mail/0/inbox');
    assert.deepEqual(deliveryWrites,[]);
    billing={...billing,canConfirmDelivery:true};
    await openBilling('Waiting for FirstLine');
    const ndr='09:00 Undeliverable INV-7314',receipt='09:30 Received INV-7314';
    if(width===320){
      rejectOnce=true;
      await evidence.tap();await result.selectOption('received');await ref.fill(receipt);await save.tap();
      await panel.getByRole('alert').waitFor();
      assert.equal(await chip('Received by FirstLine').count(),0);
      assert.equal(await save.isDisabled(),true);
      assert.equal(deliveryWrites.length,1);
      await openBilling('Waiting for FirstLine');
    }
    await evidence.tap();await result.selectOption('failed');await ref.fill('  short  ');
    assert.equal(await save.isDisabled(),true);
    await ref.fill('  '+ndr+'  ');await snapshot('pending');
    await save.evaluate(el=>{el.click();el.click();});
    await chip('Invoice email failed').waitFor();
    assert.equal(await chip('Invoice email failed').getAttribute('data-status'),'failed');
    assert.equal(deliveryWrites.length,width===320?2:1,'One failure record per double tap');
    assert.deepEqual(deliveryWrites.at(-1),{p_load_id:completed,p_revision:billing.revision,p_outcome:'failed',p_reference:ndr});
    assert.equal(await panel.getByText('Invoice email failed. Open the existing invoice to review resend options. Keep the existing invoice number and amount.',{exact:true}).count(),1);
    assert.equal(await panel.getByText('Check for a later FirstLine receipt before sending another copy.',{exact:true}).count(),1);
    assert.equal(await panel.getByRole('link',{name:/FirstLine Mobile/}).getAttribute('href'),'https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app');
    await back();await checkList('Invoice email failed');await row.tap();
    await evidence.tap();
    assert.equal(await result.locator('option[value="failed"]').count(),0,'Only a receipt can resolve an existing failure');
    await result.selectOption('received');await ref.fill(receipt);await save.tap();
    await chip('Received by FirstLine').waitFor();
    assert.equal(await chip('Received by FirstLine').getAttribute('data-status'),'received');
    assert.deepEqual(deliveryWrites.at(-1),{p_load_id:completed,p_revision:billing.revision,p_outcome:'received',p_reference:receipt});
    assert.equal(await evidence.count(),0);
    await back();await checkList('Received by FirstLine');
    await openBilling('Received by FirstLine');
    assert.equal(await button('Send to FirstLine').count(),0);
    assert.equal(await chip('Paid').count(),0);
    assert.equal(deliveryWrites.length,width===320?3:2);
    billing={...billing,status:'paid',invoice_number:invoice,source:'funding',can_edit:false,
      invoiced_at:ago(10),paid_at:ago(2),firstlineDelivery:null,canConfirmDelivery:false};
    await page.goto(origin+'/operator?company=1&invoiceLoad='+completed,{waitUntil:'domcontentloaded'});
    await chip('Paid').waitFor();
    assert.equal(await panel.getByRole('button',{name:/correct|undo|mark/i}).count(),0,'Verified funding stays read-only');
    assert.equal(writes.length,saved);
    assert.deepEqual(unexpected,[],'Manual marks cannot send email or write unrelated data');
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
    console.log('Passed company billing, persistence, duplicate guard and correction',width+'px');
  }catch(error){
    console.error(await page.locator('body').innerText(),{width,writes,unexpected,billing});throw error;
  }finally{hold?.resolve();await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{for(const width of [390,320])await scenario(browser,width);}
finally{await browser.close();}
