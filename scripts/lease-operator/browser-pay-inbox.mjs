// Local mobile portal regression using only synthetic documents, users and transactions.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {PDFDocument} from 'pdf-lib';

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = new URL(process.env.TEST_OPERATOR_ORIGIN || 'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const identifier = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const operator = {id:identifier(2),driver_user_id:identifier(1),workspace_kind:'leased',company_name:'Fixture company',driver_name:'Fixture driver',fee_bps:800,share_bps:9200};
const owner = {id:identifier(5),carrier_user_id:operator.driver_user_id,workspace_kind:'carrier',company_name:'Fixture carrier',driver_name:'Fixture owner'};
const leasePreview = {...operator,carrier_user_id:owner.carrier_user_id,driver_user_id:identifier(6)};
const earnings = {week_start:'2026-11-23',gross_cents:320000,expense_cents:15000,margin_cents:305000,has_recorded_amounts:true};
const pdf = await PDFDocument.create();
const first = pdf.addPage([400,550]);
const lines = ['Amazon Relay settlement','Net payable to Fixture driver','$4,112.15','Gross invoice','$4,795.81',
  'Narta fee (8%)','-$383.66','Weekly insurance','-$300.00','ELD','$0.00','Amazon Relay invoice TESTINVOICE21'];
lines.forEach((text,i)=>first.drawText(text,{x:28,y:520-i*28,size:14}));
pdf.addPage([400,550]).drawText('Synthetic second page',{x:30,y:480,size:18});
const bytes = Buffer.from(await pdf.save());
const hash = createHash('sha256').update(bytes).digest('hex');
function weeklyDocuments(number, date, period, gross, net) {
  const invoice = 'testinvoice' + number;
  const meta = {operator_id:operator.id,category:'other',mime_type:'application/pdf',byte_size:bytes.length,sha256:hash,
    chunk_count:1,revision:1,is_ready:true,is_current:true};
  return [
    {...meta,id:identifier(number),slot_key:'relay.statement.'+invoice,file_name:invoice+'.pdf',title:period+' · '+gross+' gross · '+net+' net after insurance'},
    {...meta,id:identifier(number+1),slot_key:'settlement.'+date+'.'+invoice,file_name:invoice+'-draft.pdf',title:'Corrected draft | '+period+' · '+net+' after insurance'},
  ];
}
const newest = weeklyDocuments(21,'2026-11-28','Nov 22–Nov 28, 2026','$4,795.81','$4,112.15');
const older = weeklyDocuments(11,'2026-11-21','Nov 15–Nov 21, 2026','$1,000.00','$920.00');
const archived = {...newest[1],id:identifier(51),slot_key:'settlement.2026-10-31.final-51',
  file_name:'published-statement.pdf',title:'Driver settlement | Oct 25–31, 2026 · $920.00 net'};
const docs = [...older,...newest,archived]; // The backend does not guarantee coverage-date order.
const native = {operator_id:operator.id,settlement_id:identifier(45),week_start:'2026-11-09',status:'draft',load_count:1,
  gross_cents:10000,invoice_gross_cents:10000,fee_eligible_gross_cents:10000,operator_share_cents:9200,carrier_share_cents:800,
  lumper_reimbursement_cents:0,carrier_deduction_cents:0,credit_cents:0,net_cents:null,estimated_net_cents:9200,
  verified_net_cents:0,negative_balance_cents:0};
const issued = {...native,settlement_id:identifier(46),week_start:'2026-11-02',status:'issued',verified_net_cents:9200,net_cents:9200};
const browser = await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH || undefined,headless:true});
try {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const user = {id:operator.driver_user_id,email:'driver@example.test',role:'authenticated',aud:'authenticated',user_metadata:{},app_metadata:{}};
  let ownerPortal = false;
  await context.addInitScript(user => {
    if (!location.protocol.startsWith('http')) return;
    Object.defineProperty(navigator,'standalone',{configurable:true,value:true});
    const exp = Math.floor(Date.now()/1000)+3600, encode = obj => btoa(JSON.stringify(obj)).replaceAll('=','').replaceAll('+','-').replaceAll('/','_');
    for (const key of ['road-ready-leased-operator-v1','owner-op-prototype-auth-v1']) localStorage.setItem(key,JSON.stringify({access_token:encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:user.id,exp,role:'authenticated'})+'.c3ludGhldGlj',
      expires_at:exp,expires_in:3600,refresh_token:'fixture',token_type:'bearer',user}));
  },user);
  const page = await context.newPage(), downloaded = [], denied = [], errors = [];
  // Keep the newest draft in its covered week while testing the home card.
  await page.clock.setFixedTime(new Date('2026-11-26T16:00:00Z'));
  page.setDefaultTimeout(10000);
  page.on('pageerror',error => errors.push(error.message));
  await context.routeWebSocket('**/*', ws => new URL(ws.url()).host===new URL(origin).host ? ws.connectToServer() : ws.close());
  await context.route('**/*',async route => {
    const req=route.request(), url=new URL(req.url()), name=url.pathname.split('/').at(-1);
    if (url.origin===origin && !url.pathname.startsWith('/api/') && (req.method()==='GET' || url.pathname.startsWith('/__nextjs'))) return route.continue();
    if (!url.hostname.endsWith('.supabase.co')) { denied.push(req.method()+' '+url.pathname); return route.abort(); }
    if (req.method()==='OPTIONS') return route.fulfill({status:204});
    let data;
    switch(name) {
      case 'rr_lease_open_driver_workspace': data=ownerPortal ? [owner,leasePreview] : [operator];break;
      case 'rr_company_my_offices':data=ownerPortal?[{owner_id:owner.carrier_user_id,role:'owner'}]:[];break;
      case 'rr_company_pending_admin_invites':data=[];break;
      case 'rr_lease_pod_invoice_drafts':
        assert.equal(ownerPortal,true);
        assert.equal(req.method(),'POST');
        assert.deepEqual(req.postDataJSON(),{p_after_load_id:null,p_limit:100,p_load_id:null});
        data=[];break;
      case 'rr_company_office_operators':data=ownerPortal?[owner,leasePreview]:[];break;
      case 'rr_lease_operators':
        assert.equal(url.searchParams.get('carrier_user_id'),'eq.'+owner.carrier_user_id);
        data=[owner,leasePreview];break;
      case 'rr_driver_tools_enabled':data=false;break;
      case 'rr_lease_owner_expenses':data=[];break;
      case 'rr_lease_owner_week_detail':
        assert.equal(req.postDataJSON().p_operator_id,owner.id);
        assert.equal(req.postDataJSON().p_week,earnings.week_start);
        data={...earnings,operator_id:owner.id,source:'carrier_own_truck',fee_bps:0,pending_loads:[],fuel_receipts:[],
          verified_loads:[{id:identifier(83),load_number:'TEST-83',service_date:earnings.week_start,gross_cents:earnings.gross_cents}],
          expenses:[{id:identifier(84),date:earnings.week_start,kind:'fuel',amount_cents:earnings.expense_cents}]};break;
      case 'rr_lease_own_pay_weeks':
        assert.equal(req.postDataJSON().p_operator_id,owner.id);
        data=[earnings];break;
      case 'rr_driver_notices': data={items:[],total:0};break;
      case 'rr_lease_settlement_totals': data=[native,issued];break;
      case 'rr_lease_wallet_documents': {
        if (url.searchParams.get('operator_id')==='eq.'+owner.id) {data=[];break;}
        assert.equal(url.searchParams.get('operator_id'),'eq.'+operator.id);
        const id=url.searchParams.get('id')?.replace(/^eq\./,'');
        data=id ? docs.find(doc=>doc.id===id) : url.searchParams.get('category')==='eq.other' ? docs : [];
        break;
      }
      case 'rr_lease_wallet_download_chunk': {
        const {p_document_id,p_index}=req.postDataJSON();assert.ok(docs.some(d=>d.id===p_document_id));assert.equal(p_index,0);
        downloaded.push(p_document_id);data=bytes.toString('base64');break;
      }
      case 'rr_lease_freight_payments':
        assert.equal(req.method(),'GET');
        assert.ok(url.searchParams.get('operator_id'));
        data=[];break;
      case 'rr_lease_week_work_index':case 'rr_lease_week_load_preview':
      case 'rr_company_health_status':case 'rr_company_broker_watch_status':case 'rr_company_ai_control_status':
        data=[];break;
      case 'rr_lease_loads':
        data=url.searchParams.get('settlement_id')==='eq.'+issued.settlement_id ?
          [{id:identifier(71),load_number:'TEST-71',actual_delivery_date:'2026-11-03',broker_name:'Fixture broker'}]:[];break;
      case 'v_driver_ledger_entries':
        data=url.searchParams.get('settlement_id')==='eq.'+issued.settlement_id ?
          [{id:identifier(72),operator_id:operator.id,settlement_id:issued.settlement_id,load_id:identifier(71),
            entry_type:'FREIGHT',status:'POSTED',amount_cents:10000,driver_effect_cents:9200,fee_bps:800}]:[];break;
      case 'rr_lease_step3_pod_status':case 'rr_lease_pod_correction_loads':
      case 'rr_lease_adjustments':case 'rr_lease_settlements':
      case 'rr_lease_cost_reviews':case 'rr_lease_driver_weekly_cost_rates':data=[];break;
      default: denied.push(req.method()+' '+url.pathname); return route.abort();
    }
    return route.fulfill({json:data});
  });
  const enterPay = async () => {
    await page.goto(origin+'/operator',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'PAY',exact:true}).tap();
    await page.getByRole('heading',{name:'Settlements',exact:true}).waitFor();
    await page.locator('button[data-unread]').first().waitFor();
  };
  const row = day => page.locator('button[data-unread]').filter({hasText:new RegExp('Nov '+day+'\\b')});
  const back = () => page.getByRole('button',{name:'Back to Pay',exact:true}).tap();
  try {
    await enterPay();
    assert.equal(await page.locator('button[data-unread]').count(),5);
    assert.match(await page.locator('button[data-unread]').first().innerText(),/Nov 22/);
    assert.match(await row(22).innerText(),/\$4,112\.15/);
    assert.equal(await row(22).getAttribute('data-unread'),'true');
    assert.match(await row(22).innerText(),/View breakdown/);
    assert.equal(downloaded.length,0);
    if (process.env.TEST_SCREENSHOT_DIR) await page.screenshot({path:process.env.TEST_SCREENSHOT_DIR+'/pay-inbox.png'});
    await row(22).tap();
    await page.getByText('Narta fee (8%)',{exact:true}).waitFor();
    assert.equal(await page.getByText('−$300.00',{exact:true}).count(),1);
    if (process.env.TEST_SCREENSHOT_DIR) await page.screenshot({path:process.env.TEST_SCREENSHOT_DIR+'/pay-detail.png'});
    await page.getByRole('button',{name:'View settlement PDF',exact:true}).tap();
    const dialog=page.getByRole('dialog',{name:'Settlement PDF'});
    await dialog.waitFor();
    await dialog.getByRole('img',{name:'Page 2 of 2'}).waitFor();
    await dialog.getByRole('button',{name:'Zoom 2×'}).tap();
    await dialog.getByRole('button',{name:'Fit width'}).tap();
    if (process.env.TEST_SCREENSHOT_DIR) await page.screenshot({path:process.env.TEST_SCREENSHOT_DIR+'/pay-pdf.png'});
    assert.ok(downloaded.includes(newest[1].id));
    await dialog.getByRole('button',{name:'Close',exact:true}).tap();
    await page.getByRole('button',{name:'View settlement PDF',exact:true}).waitFor();
    await back();
    assert.equal(await row(22).getAttribute('data-unread'),'false');
    assert.equal(await row(15).getAttribute('data-unread'),'true');
    await enterPay();
    assert.equal(await row(22).getAttribute('data-unread'),'false');
    const originalRow=page.locator('button[data-unread]').filter({hasText:'Oct 25'});
    await originalRow.getByText('$920.00',{exact:true}).tap();
    const originalDialog=page.getByRole('dialog',{name:/Oct 25/});
    await originalDialog.getByRole('img',{name:'Page 2 of 2'}).waitFor();
    assert.equal(downloaded.at(-1),archived.id);
    await originalDialog.getByRole('button',{name:'Back to Pay'}).tap();
    assert.equal(await originalRow.getAttribute('data-unread'),'false');
    await row(2).tap();
    const generated=page.getByRole('dialog',{name:/Nov 2/});
    await generated.getByRole('img',{name:'Page 1 of 1'}).waitFor();
    await generated.getByRole('button',{name:'Week details'}).tap();
    await page.getByText('Weekly breakdown',{exact:true}).waitFor();
    await back();
    await row(15).tap();
    await page.getByText('$920.00',{exact:true}).first().waitFor();
    await back();
    await row(9).tap();
    await page.getByText('Weekly breakdown',{exact:true}).waitFor();
    await back();
    assert.equal(await row(9).getAttribute('data-unread'),'false');
    ownerPortal=true;
    for (const path of ['/operator','/operator/carrier']) {
      await page.goto(origin+path,{waitUntil:'domcontentloaded'});
      if(path==='/operator/carrier')await page.getByRole('button',{name:'Other carrier tools'}).tap();
      if(path==='/operator'){
        await page.getByLabel('Profile',{exact:true}).tap();
        await page.getByRole('combobox',{name:/Workspace/}).selectOption(owner.id);
      }
      await page.getByRole('button',{name:/^Pay$/i}).tap();
      await page.getByRole('heading',{name:'Settlements',exact:true}).waitFor();
      const ownRow = page.locator('button[data-unread]').filter({hasText:'Own truck'});
      assert.match(await ownRow.innerText(),/\$3,050.00/);
      await ownRow.tap();
      await page.getByText('Recorded truck margin',{exact:true}).waitFor();
      await page.getByRole('button',{name:'View earnings PDF'}).tap();
      const ownPdf=page.getByRole('dialog',{name:'Weekly earnings PDF'});
      await ownPdf.getByRole('img',{name:/Page 1 of/}).waitFor();
      await ownPdf.getByRole('button',{name:'Close',exact:true}).tap();
      await back();
      assert.equal(await ownRow.getAttribute('data-unread'),'false');
    }
    await page.getByText('Income & expense records',{exact:true}).tap();
    await page.getByRole('heading',{name:'Income & expenses',exact:true}).waitFor();
    await page.getByRole('combobox',{name:/Workspace/}).selectOption(leasePreview.id);
    await page.getByRole('button',{name:'Pay',exact:true}).tap();
    await row(22).tap();
    await page.getByRole('button',{name:'View settlement PDF'}).waitFor();
    await back();
    await page.getByText('Statement records',{exact:true}).tap();
    await page.getByText('Your weekly statements will appear here.').waitFor();
    assert.deepEqual(errors,[]);assert.deepEqual(denied,[]);
    console.log('390px mobile: driver, owner and dispatch Pay inboxes, PDF return, unread state, leased previews and secondary records passed.');
  } catch(e) {
    console.error(await page.locator('body').innerText(), {denied,errors,downloaded}); throw e;
  }
} finally { await browser.close(); }
