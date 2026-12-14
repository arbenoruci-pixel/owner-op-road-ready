// Local mobile regression. visit() blocks off-site traffic and service workers.
// Payment and review writes are separate and both are simulated in memory.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {visit} from './browser-arrival-email.mjs';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const office={id:id(12),carrier_user_id:id(11),workspace_kind:'carrier',company_name:'Fixture office',driver_name:'Fixture owner'};
const driver={id:id(2),carrier_user_id:id(11),workspace_kind:'leased',driver_user_id:id(1),company_name:'Fixture Freight',driver_name:'Owen Reed'};
const lastWeek='2026-11-23',thisWeek='2026-11-30',hash='a'.repeat(64);
const load={id:id(31),operator_id:driver.id,load_number:'AC-32',broker_name:'Example brokerage',load_type:'FREIGHT',
  status:'closed',billing_channel:'FIRSTLINE_FACTORED',ledger_mode:'ITEMIZED',billing_status:'invoiced',
  gross_cents:321001,share_bps:9200,all_stops_done:true,date_source:'pod',pod_complete:true};
const doc={id:id(74),operator_id:driver.id,slot_key:'settlement.2026-11-23.freight-office',is_current:true,is_ready:true,
  title:'Draft | Nov 23, 2026 – Nov 29, 2026 | $2,445.18 net',file_name:'Draft.pdf',revision:1};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
const fuelDoc={id:id(51),operator_id:driver.id,title:'Diesel receipt 01',file_name:'fuel.png',mime_type:'image/png',
  byte_size:png.length,sha256:createHash('sha256').update(png).digest('hex'),chunk_count:1,is_ready:true,is_current:true};
const reads=new Set(['rr_lease_open_driver_workspace','rr_company_office_operators','rr_company_my_offices',
  'rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status','rr_driver_notices',
  'rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads','rr_driver_detention_stops',
  'rr_lease_driver_weekly_cost_rates','rr_driver_stop_mail_receipts','rr_lease_driver_route','rr_company_invoice_request_status',
  'rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status','rr_lease_week_work_index',
  'rr_lease_week_load_preview','rr_company_freight_week','rr_company_week_delivery']);

function snapshot(week,status){
  const day=week===lastWeek?'2026-11-24':week;
  return {operator_id:driver.id,driver_name:driver.driver_name,company_name:driver.company_name,eligible:true,status,
    week_start:week,settlement_id:id(41),revision:1,source_hash:hash,saved_hash:hash,
    schedules:[{kind:'insurance',weekly_cents:27500,paid_by:'carrier'},{kind:'eld',weekly_cents:1250,paid_by:'carrier'}],
    extras:[],loads:[{...load,delivery_date:day,completed_at:day+'T18:00:00Z'}],
    receipts:[{...fuelDoc,issued_on:day}],
    ledger:[{id:id(61),settlement_id:id(41),entry_type:'FUEL',status:status==='draft'?'DRAFT':'POSTED',paid_by:'carrier',
      amount_cents:-22053,driver_effect_cents:-22053,source_wallet_document_id:id(51),source_reference:'mudflap:fixture-01',
      purchased_on:day,description:'Diesel receipt 01'}]};
}

async function run(browser,width,mode){
  const isDriver=mode==='driver',legacy=mode==='legacy',issued=mode==='issued'||legacy;
  const skipReview=mode==='skip-review';
  const week=issued?thisWeek:lastWeek;
  // Draft total includes fuel, insurance and ELD. On issued weeks only the locked ledger is authoritative.
  const net=issued?215000:244518,amount=issued?'$2,150.00':'$2,445.18';
  const expected={p_operator_id:driver.id,p_week:week,p_revision:1,p_source_hash:hash,p_net_cents:net,p_confirmed:true};
  const receipt={operator_id:driver.id,week_start:week,status:'paid',payment_amount_cents:net,
    paid_at:'2026-12-02T03:50:00Z'}; // Dec 1 in Chicago
  let status=legacy?'paid':issued?'issued':'draft',paid=legacy?receipt:null;
  const writes=[],unexpected=[],documents=[],reviewWrites=[],reviewed=new Map();
  const reviewIds={fuel:fuelDoc.id,ratecon:id(110),pod:id(111)};
  let reviewReads=0,failReview=false,downloads=0;
  const fixture=await visit(browser,{width,height:width===320?650:844},{profile:isDriver?'driver':'carrier',emptyLoads:true,
    beforeNavigate:({page})=>page.clock.setFixedTime(new Date('2026-12-02T03:50:00Z')),
    intercept:async({req,url,route})=>{
      const name=url.pathname.split('/').at(-1),q=url.searchParams;
      const reply=async(json,code=200)=>{await route.fulfill({json,status:code});return true;};
      if(req.method()==='OPTIONS')return false;
      if(url.pathname==='/rest/v1/rpc/rr_company_freight_document_reviews'){
        assert.ok(!isDriver);
        assert.equal(req.method(),'POST');
        assert.match(req.headers().authorization||'',/^Bearer /);
        const args=req.postDataJSON(),scope={p_operator_id:driver.id,p_week:week};
        if(!Object.hasOwn(args,'p_kind')){
          assert.deepEqual(args,scope);
          reviewReads++;
          if(mode==='issued'&&reviewReads===1)return reply({code:'42501',message:'Unavailable'},403);
        }else{
          const kind=args.p_kind;
          assert.ok(Object.hasOwn(reviewIds,kind));
          assert.equal(typeof args.p_reviewed,'boolean');
          assert.deepEqual(args,{...scope,p_kind:kind,p_document_id:reviewIds[kind],p_reviewed:args.p_reviewed});
          reviewWrites.push([kind,args.p_reviewed]);
          if(failReview){
            failReview=false;
            return reply({code:'40001',message:'Review could not be saved.'},409);
          }
          if(args.p_reviewed)reviewed.set(kind,{kind,document_id:reviewIds[kind]});
          else reviewed.delete(kind);
        }
        return reply([...reviewed.values()]);
      }
      if(url.pathname==='/rest/v1/rpc/rr_lease_wallet_download_chunk'){
        assert.equal(req.method(),'POST');
        assert.deepEqual(req.postDataJSON(),{p_document_id:fuelDoc.id,p_index:0});
        downloads++;
        return reply(png.toString('base64'));
      }
      if(url.pathname==='/rest/v1/rpc/rr_company_record_freight_payment'){
        assert.ok(!isDriver);
        assert.equal(req.method(),'POST');
        assert.match(req.headers().authorization||'',/^Bearer /);
        const args=req.postDataJSON();
        writes.push(args);
        assert.deepEqual(args,expected);
        if(!issued&&!skipReview&&writes.length===1)return reply({code:'40001',message:'Stale source'},409);
        assert.equal(paid,null,'Only one transition may commit');
        if(issued)status='paid';
        paid=receipt;
        return reply(paid);
      }
      if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.startsWith('/rest/v1/rpc/')&&reads.has(name))){
        unexpected.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
      if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
      if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply(isDriver?[driver]:[office,driver]);
      if(['rr_company_pending_admin_invites','rr_lease_week_work_index','rr_lease_week_load_preview',
          'rr_lease_adjustments','rr_lease_driver_weekly_cost_rates','rr_company_invoice_request_status'].includes(name))return reply([]);
      if(name==='rr_company_freight_week'){
        assert.ok(!isDriver);
        const {p_operator_id,p_week}=req.postDataJSON();
        assert.equal(p_operator_id,driver.id);
        const raw=snapshot(p_week,p_week===week?status:'draft');
        if(skipReview&&p_week===week){
          raw.receipts.push({id:id(52),is_ready:true,is_current:true,issued_on:'2026-11-22',deferred_to:week});
          raw.ledger.push({id:id(62),settlement_id:id(41),entry_type:'FUEL',status:'DRAFT',paid_by:'operator',
            amount_cents:12540,driver_effect_cents:0,source_wallet_document_id:id(52),source_reference:'mudflap:fixture-02',
            purchased_on:'2026-11-22',description:'Personal diesel receipt'});
        }
        if(p_week===week&&paid&&!legacy)Object.assign(raw,{status:'paid',recorded_payment:paid});
        if(p_week<lastWeek)raw.blockers=['Fuel on hold'];
        return reply(raw);
      }
      if(name==='rr_company_week_delivery')return reply({...snapshot(req.postDataJSON().p_week,'draft'),
        email:'owen@example.test',driver_id:driver.driver_user_id,status:'ready'});
      if(name==='rr_lease_documents'&&q.has('rr_lease_loads.operator_id')){
        assert.equal(req.method(),'GET');
        assert.equal(q.get('rr_lease_loads.operator_id'),'eq.'+driver.id);
        assert.equal(q.get('load_id'),'in.('+load.id+')');
        assert.equal(q.get('kind'),'in.(ratecon,pod)');
        assert.equal(q.get('is_current'),'eq.true');
        assert.equal(q.get('is_ready'),'eq.true');
        documents.push(q.get('load_id'));
        return reply(['ratecon','pod'].map((kind,i)=>({id:id(110+i),load_id:load.id,kind,file_name:kind+'.pdf',
          is_ready:true,is_current:true,rr_lease_loads:{operator_id:driver.id}})));
      }
      if(name==='rr_lease_wallet_documents'&&q.get('id')==='eq.'+fuelDoc.id){
        assert.equal(q.get('operator_id'),'eq.'+driver.id);
        assert.equal(q.get('is_ready'),'eq.true');
        return reply(fuelDoc);
      }
      if(name==='rr_lease_wallet_documents')return reply(!issued&&q.get('category')==='eq.other'?[doc]:[]);
      if(name==='rr_lease_freight_payments'){
        assert.equal(req.method(),'GET');
        assert.equal(q.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
        if(q.get('operator_id')?.startsWith('in.')){
          assert.equal(isDriver,false);
          assert.equal(q.get('operator_id'),'in.('+office.id+','+driver.id+')');
          assert.equal(q.get('limit'),'100');
        }else assert.equal(q.get('operator_id'),'eq.'+driver.id);
        if(!paid||legacy)return reply([]);
        const {operator_id,week_start,paid_at,payment_amount_cents}=paid;
        return reply([{operator_id,week_start,paid_at,payment_amount_cents}]);
      }
      if(name==='rr_lease_settlements'){
        if(q.get('operator_id')?.startsWith('in.')){
          assert.equal(isDriver,false);
          assert.equal(req.method(),'GET');
          assert.equal(q.get('operator_id'),'in.('+office.id+','+driver.id+')');
          assert.equal(q.get('select'),'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents');
          assert.equal(q.get('limit'),'100');
          assert.equal(q.get('status'),null);
        }
        if(q.has('id'))assert.equal(q.get('id'),'eq.'+id(41));
        return reply(q.get('status')==='eq.paid'&&status!=='paid'?[]:[{id:id(41),operator_id:driver.id,week_start:week,status,
          ...(issued&&paid?{...paid,payment_reference:legacy?'CHECK-72':'Owner confirmed in MyLoad · week of '+week+' · no bank reference'}:{})}]);
      }
      if(name==='rr_lease_settlement_totals'){
        if(q.get('operator_id')?.startsWith('in.')){
          assert.equal(isDriver,false);
          assert.equal(req.method(),'GET');
          assert.equal(q.get('operator_id'),'in.('+driver.id+')');
          assert.equal(q.get('select'),'settlement_id,operator_id,week_start,status,load_count,invoice_gross_cents,fee_eligible_gross_cents,lumper_reimbursement_cents,credit_cents,estimated_net_cents,verified_net_cents,net_cents,negative_balance_cents');
          assert.equal(q.get('order'),'week_start.desc,operator_id.asc');
          assert.equal(q.get('limit'),'100');
        }
        if(q.has('settlement_id')){
          assert.equal(q.get('settlement_id'),'eq.'+id(41));
          assert.equal(q.get('week_start'),'eq.'+week);
          assert.equal(q.get('operator_id'),'eq.'+driver.id);
        }
        return reply([{settlement_id:id(41),operator_id:driver.id,week_start:week,status,load_count:1,
          invoice_gross_cents:321001,fee_eligible_gross_cents:321001,lumper_reimbursement_cents:0,credit_cents:0,
          estimated_net_cents:issued?net:-22053,verified_net_cents:status==='draft'?0:net,net_cents:status==='draft'?null:net,negative_balance_cents:0}]);
      }
      return false;
    }});
  const {page}=fixture;
  const panel=page.getByRole('region',{name:'Weekly settlement',exact:true});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const mark=button('Paid'),dialog=page.getByRole('dialog',{name:'Mark as Paid'});
  const confirm=dialog.getByRole('button',{name:'Mark as Paid',exact:true});
  async function fits(){
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Mobile view fits screen');
    if(await dialog.isVisible())assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'Dialog fits screen');
  }
  async function prepare(){
    await mark.tap();
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(amount));
    assert.match(await dialog.innerText(),/Owen Reed/);
    assert.match(await dialog.innerText(),/No money or email will be sent/);
    assert.equal(await dialog.locator('input,select,textarea').count(),0,'No extra payment fields are required');
    assert.ok(await confirm.isEnabled());
    await fits();
  }
  async function checkDocuments(){
    const summary=panel.getByText('View documents',{exact:true});
    const sections=panel.locator('details').filter({has:page.getByText('View documents',{exact:true})});
    const labels={fuel:/^Reviewed · .*Diesel receipt 01/,ratecon:/^Reviewed · .*ratecon\.pdf/,pod:/^Reviewed · .*pod\.pdf/};
    const box=(kind,checked)=>sections.getByRole('checkbox',{name:labels[kind],checked});
    const count=n=>sections.getByText(new RegExp(n+' of 1 receipts? reviewed')).waitFor();
    async function toggle(kind,value){
      await box(kind,!value).tap();
      await box(kind,value).waitFor();
      assert.deepEqual(reviewWrites.at(-1),[kind,value]);
      assert.deepEqual(writes,[],'Reviewing documents must never record payment');
    }
    await summary.waitFor();
    assert.deepEqual(documents,[],'Fetch load documents only when opened');
    assert.equal(reviewReads,0,'Read reviews only when opened');
    await summary.tap();
    for(const name of ['Open POD','Open rate confirmation','Open fuel receipt'])await button(name).waitFor();
    assert.ok(documents.length>0);
    if(mode==='issued'){
      await sections.getByRole('alert').waitFor();
      assert.ok(await box('fuel',false).isDisabled());
      await button('Retry').tap();
    }
    await count(0);
    for(const kind of Object.keys(labels))await box(kind,false).waitFor();
    assert.equal(await sections.getByText('Mark reviewed',{exact:true}).count(),3);
    assert.ok(reviewReads>0);
    assert.equal(downloads,0);
    await fits();
    if(mode==='draft'){
      await button('Open fuel receipt').tap();
      const image=sections.getByRole('img',{name:fuelDoc.file_name});
      await image.waitFor();
      await image.evaluate(img=>img.decode());
      await button('Close').tap();
      await image.waitFor({state:'hidden'});
      assert.equal(downloads,1);
      assert.deepEqual(reviewWrites,[],'Opening a file alone does not review it');
      await toggle('fuel',true);
      await count(1);
      await sections.getByText('✓ Reviewed',{exact:true}).waitFor();
      const before=reviewReads;
      await summary.tap();
      await sections.getByText('Open fuel receipt',{exact:true}).waitFor({state:'detached'});
      await summary.tap();
      await box('fuel',true).waitFor();
      await count(1);
      assert.ok(reviewReads>before,'The server remembers the review when reopened');
      await toggle('ratecon',true);
      await box('pod',false).waitFor();
      await toggle('pod',true);
      await toggle('fuel',false);
      await count(0);
      assert.equal(await sections.getByText('✓ Reviewed',{exact:true}).count(),2,'Only receipts contribute to the counter');
      await toggle('pod',false);
      await toggle('ratecon',false);
      failReview=true;
      await box('fuel',false).tap();
      await sections.getByRole('alert').first().waitFor();
      await box('fuel',false).waitFor();
      await count(0);
      assert.deepEqual(reviewWrites,[['fuel',true],['ratecon',true],['pod',true],['fuel',false],
        ['pod',false],['ratecon',false],['fuel',true]]);
      assert.equal(reviewed.size,0);
      assert.deepEqual(writes,[]);
    }
    await summary.tap();
  }
  async function verifyPaid(){
    const label=legacy?'Paid Dec 1, 2026':'Marked paid Dec 1, 2026';
    await panel.getByText(label,{exact:true}).waitFor();
    assert.equal(await mark.count(),0);
    const row=page.getByRole('button',{name:new RegExp('RoadReady, '+label)});
    await row.waitFor();
    assert.ok((await row.innerText()).includes(amount));
    assert.equal(await page.getByRole('button',{name:/Draft from office/}).count(),0);
    await fits();
  }
  try{
    if(isDriver){
      await page.waitForLoadState('networkidle');
      await page.getByRole('button',{name:'PAY',exact:true}).tap();
      await page.getByRole('button',{name:/Draft from office/}).waitFor();
      assert.equal(await page.getByRole('button',{name:/^(Mark as Paid|Paid)$/}).count(),0);
      assert.equal(await panel.count(),0);
    }else{
      await page.getByLabel('Profile',{exact:true}).tap();
      await page.getByRole('button',{name:'Company control',exact:true}).tap();
      await page.getByTestId('today-driver').filter({hasText:driver.driver_name}).tap();
      await page.getByRole('button',{name:/^Settlements\b/i}).tap();
      if(legacy){
        await verifyPaid();
        await checkDocuments();
        assert.deepEqual(writes,[]);
      }else{
        if(!issued){
          await button('Generate settlement').waitFor();
          assert.equal(await mark.count(),0,'Open draft cannot be marked paid');
          await button('Last week').tap();
          await mark.waitFor();
          await button('Previous week').tap();
          await panel.getByText(/Check on hold/).waitFor();
          assert.equal(await mark.count(),0,'Held week cannot be marked paid');
          await button('Last week').tap();
        }
        if(!skipReview)await checkDocuments();
        if(skipReview){
          const summary=panel.getByRole('region',{name:'How the weekly check is calculated'});
          await summary.getByText('Fuel · driver paid',{exact:true}).waitFor();
          assert.ok((await summary.innerText()).includes('1 receipt · $125.40 · $0 deducted'));
          assert.ok((await summary.innerText()).includes('Fuel · company paid'));
          assert.ok((await summary.innerText()).includes(amount));
        }
        await prepare();
        await dialog.getByRole('button',{name:'Cancel'}).tap();
        await dialog.waitFor({state:'hidden'});
        assert.deepEqual(writes,[]);
        if(!issued&&!skipReview){
          await prepare();
          await confirm.tap();
          await panel.getByRole('alert').filter({hasText:/This week changed/}).waitFor();
          assert.deepEqual(writes,[expected]);
          assert.equal(await panel.getByText('Paid amount').count(),0);
        }
        await prepare();
        await confirm.evaluate(node=>{node.click();node.click();});
        await verifyPaid();
        await button('Refresh').tap();
        await verifyPaid();
        if(!issued){
          await page.getByRole('button',{name:/RoadReady, Marked paid Dec 1, 2026/}).tap();
          await page.getByText(/Payment recorded by the carrier/).waitFor();
          assert.equal(await page.getByRole('dialog').count(),0,'Old draft does not open automatically');
          await page.getByText('Original statement before payment',{exact:true}).waitFor();
        }
        assert.deepEqual(writes,issued||skipReview?[expected]:[expected,expected]);
        if(skipReview){
          assert.deepEqual({reviewReads,downloads,documents,reviewWrites},
            {reviewReads:0,downloads:0,documents:[],reviewWrites:[]},'Paid works without opening or checking any document');
        }
      }
    }
    assert.deepEqual(unexpected,[],'No email, transfer or unrelated write');
    fixture.check();
    console.log('PASS weekly payment '+mode+' at '+width+'px');
  }catch(error){
    console.error(await page.locator('body').innerText().catch(e=>e.message),{unexpected,writes});throw error;
  }finally{await fixture.context.close();}
}

const browser=process.env.TEST_BROWSER==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await run(browser,320,'draft');
  await run(browser,375,'skip-review');
  await run(browser,390,'issued');
  await run(browser,375,'legacy');
  await run(browser,375,'driver');
}finally{await browser.close();}
