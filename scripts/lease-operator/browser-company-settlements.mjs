// Local-only mobile regression. visit() blocks service workers and intercepts remote requests.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const relay=id(21),freight=id(22);
const pdf=await PDFDocument.create();
pdf.addPage([400,550]).drawText('Corrected draft | Nov 22–28, 2026 | $2,687.14 net',{size:13,x:15,y:510});
const bytes=Buffer.from(await pdf.save());
const sha256=createHash('sha256').update(bytes).digest('hex');
function week(operator_id,n,start,end,reported,corrected){
  const period='Nov '+start+'–'+end+', 2026',invoice='fixture-'+start;
  const common={operator_id,category:'other',mime_type:'application/pdf',is_ready:true,is_current:true,
    byte_size:bytes.length,chunk_count:1,sha256,revision:1};
  return [
    {...common,id:id(n),slot_key:'relay.statement.'+invoice,file_name:invoice+'.pdf',title:period+' · '+reported+' net'},
    {...common,id:id(n+1),slot_key:'settlement.2026-11-'+end+'.'+invoice,file_name:invoice+'-draft.pdf',
      title:(corrected?'Corrected draft':'Draft')+' | '+period+' · '+(corrected||reported)+' net'},
  ];
}
// The drivers deliberately share an invoice suffix and week. Only the operator ID separates them.
const docs=[...week(relay,101,15,21,'$1,300.00'),...week(freight,201,22,28,'$777.00'),
  ...week(relay,111,8,14,'$950.00'),...week(relay,121,22,28,'$4,000.00','$2,687.14')];
const load={id:id(303),operator_id:freight,load_type:'FREIGHT',load_number:'7041',broker_name:'Fixture freight',
  status:'closed',actual_delivery_date:'2026-11-24',pickup_at:'2026-11-23T18:00:00Z',pickup_timezone:'America/Chicago',
  pickup_address:'Chicago, IL',delivery_address:'Madison, WI',gross_cents:97000,updated_at:'2026-11-24T19:00:00Z'};
const reads=new Set(['rr_company_freight_week','rr_lease_open_driver_workspace','rr_company_office_operators','rr_company_my_offices',
  'rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status','rr_driver_notices',
  'rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads','rr_driver_detention_stops',
  'rr_lease_driver_weekly_cost_rates','rr_lease_wallet_download_chunk','rr_driver_stop_mail_receipts','rr_lease_driver_route']);

async function run(browser,admin,width){
  // visit() signs in as user 11. Use a distinct office owner for delegated access.
  const owner=id(admin?91:11);
  const operators=['Alex Miller','Maya Flores','Owen Reed'].map((driver_name,i)=>({
    id:[id(12),relay,freight][i],workspace_kind:i?'leased':'carrier',carrier_user_id:owner,driver_user_id:i?id(70+i):null,
    driver_name,company_name:['Fixture office','Fixture Relay','Fixture Express'][i],
  }));
  let opened=false,selected=null;
  const writes=[],downloaded=[];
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
    if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.includes('/rpc/')&&reads.has(name))){
      writes.push(req.method()+' '+url.pathname);
      await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace'&&!admin)return reply(operators);
    if(!opened)return false;
    if(name==='rr_company_freight_week'){
      assert.ok(!admin);const {p_operator_id,p_week}=req.postDataJSON();assert.equal(p_operator_id,selected);
      return reply({operator_id:selected,week_start:p_week,source_hash:'a'.repeat(64),revision:0,eligible:false,schedules:[],extras:[]});
    }
    if(name==='rr_company_my_offices')return reply([{owner_id:owner,role:admin?'admin':'owner'}]);
    if(name==='rr_company_office_operators')return reply([...operators,{...operators[1],id:id(90),carrier_user_id:id(99),driver_name:'Foreign driver'}]);
    if(name==='rr_company_pending_admin_invites'||name==='rr_lease_pod_invoice_drafts'||name==='rr_company_billing_status')return reply([]);
    if(name==='rr_lease_loads'){
      const scope=q.get('operator_id');
      assert.ok(scope&&!scope.includes(id(90)));
      const rows=scope.includes(freight)&&(!q.has('status')||q.get('status').includes('closed'))?[load]:[];
      return reply(rows,{'access-control-expose-headers':'Content-Range','content-range':rows.length?'0-0/1':'*/0'});
    }
    if(name==='rr_lease_settlements'&&q.get('operator_id')?.startsWith('in.')){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),'in.('+operators.map(o=>o.id).join(',')+')');
      assert.equal(q.get('select'),'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents');
      assert.equal(q.get('status'),null);
      assert.equal(q.get('limit'),'100');
      return reply([]); // No native statement or outstanding draft alert for these Relay weeks.
    }
    if(['rr_lease_settlements','rr_lease_settlement_totals','rr_lease_wallet_documents','rr_lease_adjustments'].includes(name)){
      assert.ok(selected,'Only fetch individual pay history after choosing a driver');
      assert.equal(q.get('operator_id'),'eq.'+selected,name+' must stay within the selected driver');
      if(name!=='rr_lease_wallet_documents'||q.get('category')!=='eq.other')return reply([]);
      assert.equal(q.get('is_current'),'eq.true');
      assert.equal(q.get('is_ready'),'eq.true');
      const rows=docs.filter(d=>d.operator_id===selected);
      return reply(q.has('id')?rows.find(d=>'eq.'+d.id===q.get('id'))||null:rows);
    }
    if(name==='rr_lease_wallet_download_chunk'){
      assert.equal(selected,relay);
      assert.deepEqual(req.postDataJSON(),{p_document_id:id(122),p_index:0});
      downloaded.push(id(122));
      return reply(bytes.toString('base64'));
    }
    return false;
  }});
  const {page}=fixture;
  const button=name=>page.getByRole('button',{name});
  const driver=name=>page.getByTestId('today-driver').filter({hasText:name});
  const rows=page.locator('button[data-unread]');
  async function fit(){
    await page.waitForLoadState('networkidle');
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,'Settlement view overflows at '+width+'px');
  }
  try{
    await page.clock.setFixedTime(new Date('2026-11-26T16:00:00Z'));
    opened=true;
    if(admin)await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    else{
      await page.getByLabel('Profile',{exact:true}).tap();
      await button(/^Company control$/i).tap();
    }
    await page.getByRole('heading',{name:/My drivers/i}).waitFor();
    await driver('Maya Flores').waitFor();
    assert.equal(await driver('Foreign driver').count(),0);
    selected=relay;
    await driver('Maya Flores').tap();
    await button(/^Settlements\b/i).waitFor();
    // A driver with no local freight opens directly to weekly statements.
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(),3);
    await page.getByRole('heading',{name:'Settlements · 3'}).waitFor();
    assert.equal(await button(/^Settlements\b/i).getAttribute('aria-pressed'),'true');
    for(const [index,date,amount] of [[0,'Nov 22','$2,687.14'],[1,'Nov 15','$1,300.00'],[2,'Nov 8','$950.00']]){
      const text=await rows.nth(index).innerText();
      assert.ok(text.includes(date)&&text.includes(amount)&&text.includes('Draft'),text);
    }
    assert.deepEqual(downloaded,[]);
    await fit();
    if(process.env.COMPANY_SCREENSHOTS)await page.screenshot({path:process.env.COMPANY_SCREENSHOTS+'/settlements-'+width+'.png'});
    await rows.first().tap();
    await page.getByRole('region',{name:'Amazon Relay settlement'}).getByText('$2,687.14',{exact:true}).waitFor();
    await button(/^View settlement PDF$/i).tap();
    const dialog=page.getByRole('dialog',{name:'Settlement PDF'});
    await dialog.getByRole('img',{name:'Page 1 of 1'}).waitFor();
    assert.ok(downloaded.length>0);
    await dialog.getByRole('button',{name:'Close',exact:true}).tap();
    await button(/^Back to Pay$/i).tap();
    await rows.nth(2).waitFor();
    assert.equal(await rows.first().getAttribute('data-unread'),'false');
    await button(/^Loads\b/i).tap();
    await page.getByText('No loads assigned.',{exact:true}).waitFor();
    await button(/^Settlements\b/i).tap();
    await rows.nth(2).waitFor();
    await button(/Back to overview/i).tap();
    await driver('Owen Reed').waitFor();
    selected=freight;
    await driver('Owen Reed').tap();
    await button(/^Loads\b/i).tap();
    await button(/Load #7041/).waitFor();
    await button(/^Settlements\b/i).tap();
    await rows.filter({hasText:'$777.00'}).waitFor();
    assert.equal(await rows.count(),1);
    assert.equal(await rows.first().getAttribute('data-unread'),'true');
    assert.doesNotMatch(await page.locator('body').innerText(),/2,687\.14|Maya Flores/);
    await fit();
    fixture.check();
    assert.deepEqual(writes,[]);
    console.log('Passed Company Control settlements, corrected PDF and driver isolation',admin?'admin':'owner',width+'px.');
  }catch(error){
    console.error(await page.locator('body').innerText(),{writes,downloaded});
    throw error;
  }finally{await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await run(browser,false,390);
  await run(browser,true,320);
}finally{await browser.close();}
