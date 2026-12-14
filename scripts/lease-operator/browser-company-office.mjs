// Local-only office regression. All identities, documents, loads and RPC results are synthetic.
import assert from 'node:assert/strict';
import {visit} from './browser-arrival-email.mjs';
import {companyRead} from './company-read-fixture.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const reads=new Set(['rr_company_freight_week','rr_lease_open_driver_workspace','rr_company_my_offices','rr_company_office_operators',
  'rr_company_pending_admin_invites','rr_driver_notices','rr_driver_open_terminal_loads','rr_driver_detention_stops',
  'rr_lease_pod_correction_loads','rr_lease_driver_weekly_cost_rates','rr_lease_step3_pod_status','rr_lease_driver_route',
  'rr_driver_stop_mail_receipts','rr_lease_pod_invoice_drafts','rr_company_billing_status','rr_lease_step3_worklist',
  'rr_lease_step3_firstline_proofs','rr_lease_step3_company_summary']);
const one=id(21),two=id(22);
const loads=[one,two,one,two].map((operator_id,i)=>({
  id:id(101+i),operator_id,load_number:'ROAD-'+(i+1),load_type:'FREIGHT',broker_name:'Example Freight',
  billing_channel:'FIRSTLINE_FACTORED',status:['picked_up','assigned','closed','cancelled'][i],gross_cents:120000,
}));
const settlements=[one,two,one].map((operator_id,i)=>({
  id:id(201+i),operator_id,driver_name:i===1?'Owen Reed':'Maya Flores',week_start:'2026-11-16',status:i===2?'issued':'draft',
}));
const intake=[{source_ref:'example',attachment_ref:'proof',file_name:'Original file.pdf',proposal:{kind:'bol'}},
  {source_ref:'driver_upload:'+id(64),attachment_ref:'file',file_name:'Driver original.pdf',proposal:{kind:'pod'}}];
async function run(browser,admin,width){
  const owner=id(admin?91:11);
  const operators=['Alex Miller','Maya Flores','Owen Reed'].map((driver_name,i)=>({
    id:[id(12),one,two][i],workspace_kind:i?'leased':'carrier',carrier_user_id:owner,
    driver_user_id:i?id(80+i):null,driver_name,company_name:'Fixture company '+i,
  }));
  const denied=[],totals=[],sourceQueries=[];
  let opened=false,office=false,drafts=0,summary=0;
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'carrier',intercept:async({req,url,route})=>{
    const name=url.pathname.split('/').pop(),q=url.searchParams;
    const reply=async(json,status=200)=>{await route.fulfill({json,status});return true;};
    if(req.method()==='OPTIONS')return false;
    const read=companyRead(req,url,{operatorId:one,owner:!admin});
    if(read)return reply(read);
    if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.includes('/rpc/')&&reads.has(name))){
      denied.push(req.method()+' '+url.pathname);await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace'&&!admin)return reply(operators);
    if(!opened)return false;
    if(name==='rr_company_my_offices')return reply([{owner_id:owner,role:admin?'admin':'owner'}]);
    if(name==='rr_company_office_operators')return reply([...operators,{...operators[1],id:id(90),carrier_user_id:id(99)}]);
    if(['rr_company_pending_admin_invites','rr_company_billing_status','rr_lease_settlements'].includes(name))return reply([]);
    if(name==='rr_lease_pod_invoice_drafts'){if(office)drafts++;return reply([]);}
    if(name==='rr_lease_loads'){
      if(!office||q.has('status'))return reply([]);
      assert.equal(q.get('operator_id'),'in.('+operators.map(o=>o.id).join(',')+')');
      return reply(loads);
    }
    if(url.pathname==='/api/operator/intake/review')return reply({intake,pods:[],amazon:[]});
    if(url.pathname==='/api/operator/imports/review')return admin?reply({error:'Report temporarily unavailable'},503):reply({});
    if(name==='rr_company_freight_week'){
      assert.equal(admin,false);
      const {p_operator_id,p_week}=req.postDataJSON();
      assert.equal(p_operator_id,one);
      return reply({operator_id:p_operator_id,week_start:p_week,revision:0,source_hash:'a'.repeat(64),schedules:[],extras:[],eligible:false});
    }
    if(name==='rr_lease_step3_worklist')return reply({settlements});
    if(name==='rr_lease_freight_payments'){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),office?'eq.'+one:'in.('+operators.map(o=>o.id).join(',')+')');
      assert.equal(q.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
      if(!office)assert.equal(q.get('limit'),'100');
      return reply([]);
    }
    if(name==='rr_lease_step3_company_summary'){summary++;return reply({pendingFirstLineEvents:0});}
    if(name==='rr_lease_settlement_totals'){
      if(q.has('settlement_id'))totals.push(q.get('settlement_id'));
      else assert.equal(q.get('operator_id'),'eq.'+one);
      return reply([]);
    }
    if(name==='rr_lease_wallet_documents'&&office){
      assert.equal(q.get('operator_id'),'eq.'+one);
      return reply(q.get('category')==='eq.other'?[{id:id(401),slot_key:'settlement.2026-11-21.sample',title:'Draft | Nov 15–21, 2026'}]:[]);
    }
    if(name==='rr_lease_adjustments'&&office)return reply([]);
    if(name==='rr_lease_documents'){if(office)sourceQueries.push(q.get('load_id'));return reply([]);}
    return false;
  }});
  const {page}=fixture;
  const group=label=>page.locator('summary').filter({hasText:label});
  const options=select=>select.locator('option').evaluateAll(choices=>choices.map(o=>o.value));
  async function fit(){
    await page.waitForLoadState('networkidle');
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,'Office view overflows at '+width+'px');
  }
  try{
    opened=true;
    if(admin)await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    else{
      await page.getByLabel('Profile',{exact:true}).tap();
      await page.getByRole('button',{name:/^Company control$/i}).tap();
    }
    await page.getByTestId('today-driver').first().waitFor();
    office=true;
    await page.getByRole('button',{name:'Office tools'}).tap();
    await group('Documents & dispatch').filter({hasText:'2 in intake'}).waitFor();
    for(const label of ['Invoices & PODs','Driver settlements & expenses','Reports & payments','Other actions']){
      await group(label).waitFor();
    }
    await fit();
    if(process.env.COMPANY_SCREENSHOTS)await page.screenshot({path:process.env.COMPANY_SCREENSHOTS+'/office-'+width+'.png'});
    assert.deepEqual([drafts,summary,totals,sourceQueries],[0,0,[],[]]);
    await group('Documents & dispatch').tap();
    await group('Original file.pdf').tap();
    const form=page.locator('form').filter({hasText:'File original as DRAFT'}).first();
    const operator=form.locator('[name=operatorId]'),load=form.locator('[name=loadId]');
    const kind=form.getByLabel('Document type'),week=form.locator('[name=settlementId]');
    assert.ok(await load.isDisabled());
    await operator.selectOption(one);
    assert.deepEqual(await options(load),['',id(101)]);
    await load.selectOption(id(101));
    await operator.selectOption(two);
    assert.equal(await load.inputValue(),'');
    assert.deepEqual(await options(load),['',id(102)]);
    // A stale choice injected after the operator switch must be rejected before submission.
    await load.evaluate((select,value)=>select.add(new Option('Stale choice',value)),id(101));
    await load.selectOption(id(101));
    await form.locator('[name=reason]').fill('Synthetic test');
    await form.getByRole('button',{name:'File original as DRAFT'}).tap();
    await form.getByText('Choose a load for this operator.').waitFor();
    await kind.selectOption('ratecon');
    await operator.selectOption(id(12));
    assert.equal(await load.evaluate(el=>el.required),false);
    await form.locator('[name=broker]').waitFor();
    await kind.selectOption('fuel');
    assert.deepEqual(await options(operator),['',one,two]);
    await operator.selectOption(one);
    assert.deepEqual(await options(week),['',id(201)]);
    await week.selectOption(id(201));
    await operator.selectOption(two);
    assert.equal(await week.inputValue(),'');
    assert.deepEqual(await options(week),['',id(202)]);
    await kind.selectOption('expense');
    await operator.selectOption(one);
    assert.deepEqual(await options(week),['',id(201)]);
    await fit();
    await group('Original file.pdf').tap();
    await group('Driver original.pdf').tap();
    const received=group('Driver original.pdf').locator('..').locator('form');
    await received.locator('[name=operatorId]').selectOption(two);
    assert.equal(await received.locator('[name=loadId]').evaluate(el=>el.required),false);
    await group('Documents & dispatch').tap();
    await group('Driver settlements & expenses').tap();
    const draft=group('Owen Reed · 2026-11-16');
    await draft.waitFor();
    assert.deepEqual(totals,[]);
    await draft.tap();
    await page.getByText('Totals unavailable',{exact:true}).waitFor();
    assert.deepEqual(totals,['eq.'+id(202)]);
    const history=page.getByRole('combobox',{name:/^Settlement history/});
    assert.deepEqual(await options(history),['',one,two]);
    await history.selectOption(one);
    await page.getByRole('heading',{name:'Settlements · 1'}).waitFor();
    await page.getByRole('button',{name:/Nov 15.*21.*Draft/}).waitFor();
    await fit();
    await history.selectOption('');
    await group('Driver settlements & expenses').tap();
    await group('Other actions').tap();
    await group('ROAD-1').waitFor();
    assert.deepEqual(sourceQueries,[]);
    await group('ROAD-1').tap();
    await page.getByText(/File the cancellation attachment/).waitFor();
    assert.deepEqual(sourceQueries,['eq.'+id(101)]);
    await group('Other actions').tap();
    await group('Invoices & PODs').tap();
    const invoices=page.getByRole('region',{name:'Freight invoice drafts'});
    await invoices.getByText('No invoices need action.',{exact:true}).waitFor();
    assert.deepEqual(await invoices.getByRole('button').locator('b').allTextContents(),['0','0','0']);
    assert.equal(drafts,1);
    await group('Reports & payments').tap();
    await page.getByText('Own truck verified revenue',{exact:true}).waitFor();
    assert.equal(summary,1);
    if(admin)await page.getByText('Report temporarily unavailable',{exact:true}).waitFor();
    await fit();
    fixture.check();assert.deepEqual(denied,[]);
    console.log('Passed lazy office tools, scoped intake, mobile layout and no writes',admin?'admin':'owner',width+'px.');
  }catch(error){
    console.error(await page.locator('body').innerText(),{denied,drafts,summary,totals,sourceQueries});
    throw error;
  }finally{await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await run(browser,false,390);
  await run(browser,true,320);
}finally{await browser.close();}
