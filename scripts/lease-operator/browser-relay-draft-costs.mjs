// Local, synthetic account and wallet only. visit() blocks all unhandled data traffic.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {visit} from './browser-arrival-email.mjs';
import {fixture as sourceFixture,digest} from './relay-cost-fixture.mjs';
import {buildRelayPdf} from '../../lib/rr-lease/relay-pdf.js';
import {extraTotals} from '../../app/operator/relayDraftCosts.js';

const imported=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=imported.default||imported;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname),'Use the local fixture server.');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const outputDir=process.env.TEST_OUTPUT_DIR,reports=[];
if(outputDir)await mkdir(outputDir,{recursive:true});
const reads=new Set(['rr_company_freight_week','rr_lease_open_driver_workspace','rr_company_office_operators',
  'rr_company_my_offices','rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status',
  'rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads',
  'rr_driver_detention_stops','rr_lease_driver_weekly_cost_rates','rr_driver_stop_mail_receipts','rr_lease_driver_route',
  'rr_lease_wallet_download_chunk']);

async function run(browser,{width=390,denied=false,driver=false}={}){
  const f=await sourceFixture(),operatorId=id(driver?2:21),reportId=id(101),owner=id(91),driverName='Maya Flores';
  const base={...f.context.base,recoveryCents:0,netCents:61000};
  const quote={...f.source,...f.quote,driverName,companyName:'Fixture Relay',recoveryCents:0,recoveryRemainingCents:0,netCents:base.netCents};
  const reportBytes=Buffer.from(await buildRelayPdf(quote,f.workbook));
  const initialExtras=driver?[{id:id(301),kind:'eld',description:'Fixture device setup',amountCents:12550,reference:'TEST-ELD'}]:[];
  let model={...f.context,operatorId,reportId,draftId:id(102),revision:0,stamp:'a'.repeat(64),base,extras:initialExtras,
    netCents:extraTotals(base,initialExtras).net};
  const walletBase={operator_id:operatorId,category:'other',is_current:true,is_ready:true,revision:1,
    mime_type:'application/pdf',chunk_count:1,issued_on:'2026-01-15'};
  const report={...walletBase,id:reportId,file_name:'Fixture-Amazon-original.pdf',slot_key:'relay.statement.'+quote.invoiceId.toLowerCase(),
    title:'Jan 4–10, 2026 · $1,000.00 gross',byte_size:reportBytes.length,sha256:digest(reportBytes)};
  let draft;
  const bytesById=new Map([[reportId,reportBytes]]),posts=[],getCalls=[],downloads=[],receipts=new Map(),unexpected=[];
  let opened=false,applied=0,failFirst=!denied&&!driver,injectConcurrent=false;
  async function draftFile(){
    const bytes=Buffer.from(await buildRelayPdf({...quote,extras:model.extras,netCents:model.netCents,draftCostRevision:model.revision}));
    bytesById.set(model.draftId,bytes);
    draft={...walletBase,id:model.draftId,revision:model.revision+1,file_name:'Fixture-Settlement-r'+model.revision+'.pdf',
      slot_key:'settlement.2026-01-10.'+quote.invoiceId.toLowerCase(),
      title:(denied?'Settlement':'Draft')+' | Jan 4–10, 2026 · '+money(model.netCents)+' net',byte_size:bytes.length,sha256:digest(bytes)};
  }
  await draftFile();
  async function replace(extras){
    const revision=model.revision+1;
    model={...model,revision,draftId:id(102+revision),stamp:digest('fixture revision '+revision),extras:structuredClone(extras),
      netCents:extraTotals(base,extras).net};
    await draftFile();
  }
  const operators=[{id:id(12),workspace_kind:'carrier',carrier_user_id:owner,driver_name:'Fixture owner',company_name:'Fixture office'},
    {id:operatorId,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(71),driver_name:driverName,company_name:'Fixture Relay'}];
  const environment=await visit(browser,{width,height:width===320?680:844},{profile:driver?'driver':'carrier',emptyLoads:true,
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').at(-1),q=url.searchParams;
      const reply=async(json,status=200,headers={})=>{await route.fulfill({status,json,headers});return true;};
      if(url.origin===origin&&url.pathname==='/api/operator/relay-draft-costs'){
        assert.ok(!driver,'Drivers must never request the company editor API');
        assert.match(req.headers().authorization||'',/^Bearer /);
        if(req.method()==='GET'){
          assert.equal(q.get('operatorId'),operatorId);assert.equal(q.get('reportId'),reportId);
          getCalls.push({operatorId,reportId});
          return reply(denied?{editable:false,reason:'This issued settlement is available for viewing only.'}:model);
        }
        assert.equal(req.method(),'POST');assert.ok(!denied,'Issued history cannot be posted');
        const body=req.postDataJSON();posts.push(body);
        assert.equal(body.operatorId,operatorId);assert.equal(body.reportId,reportId);
        const prior=receipts.get(body.requestId);
        if(prior){assert.deepEqual(body,prior.body);return reply({...prior.result,status:'existing'});}
        if(injectConcurrent){
          injectConcurrent=false;
          await replace([...model.extras,{id:id(300),kind:'other',description:'Saved by another editor',amountCents:1000,reference:'OTHER-10'}]);
          return reply({code:'stale',error:'Another editor changed this draft. Review the saved draft.'},409);
        }
        assert.equal(body.draftId,model.draftId);assert.equal(body.revision,model.revision);assert.equal(body.stamp,model.stamp);
        await replace(body.extras);applied++;
        receipts.set(body.requestId,{body:structuredClone(body),result:structuredClone(model)});
        if(failFirst){failFirst=false;return reply({error:'Fixture receipt was lost after saving.'},503);}
        return reply({...model,status:'saved'});
      }
      if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.includes('/rpc/')&&reads.has(name))){
        unexpected.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      if(name==='rr_lease_wallet_download_chunk'){
        const body=req.postDataJSON();assert.equal(body.p_index,0);
        const bytes=bytesById.get(body.p_document_id);assert.ok(bytes,'Only fixture originals may be downloaded');
        downloads.push(body.p_document_id);return reply(bytes.toString('base64'));
      }
      if(name==='rr_lease_wallet_documents'){
        assert.equal(q.get('operator_id'),'eq.'+operatorId);
        if(q.get('category')!=='eq.other')return reply([]);
        assert.equal(q.get('is_ready'),'eq.true');assert.equal(q.get('is_current'),'eq.true');
        assert.equal(q.get('mime_type'),'eq.application/pdf');
        if(q.has('id')){
          const wanted=q.get('id').slice(3),found=[report,draft].find(row=>row.id===wanted);
          assert.ok(found,'Only a current source or draft is requested');return reply(found);
        }
        return reply([report,draft]);
      }
      if(['rr_lease_settlements','rr_lease_settlement_totals','rr_lease_adjustments','rr_lease_driver_weekly_cost_rates'].includes(name))return reply([]);
      if(name==='rr_lease_loads')return reply([],200,{'access-control-expose-headers':'Content-Range','content-range':'*/0'});
      if(!opened||driver)return false;
      if(name==='rr_company_my_offices')return reply([{owner_id:owner,role:'admin'}]);
      if(name==='rr_company_office_operators')return reply(operators);
      if(['rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status'].includes(name))return reply([]);
      return false;
    }});
  const {page}=environment,button=name=>page.getByRole('button',{name,exact:true});
  const panel=page.getByRole('region',{name:'Draft additional costs'});
  const screenshots=[];
  async function capture(name){
    if(!outputDir)return;
    const path=outputDir+'/'+name+'-'+width+'.png';
    await page.screenshot({path,fullPage:true});screenshots.push(path);
  }
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow at '+width+'px');
  async function add(kind,description,amount,reference=''){
    await panel.getByRole('button',{name:'+ Add item',exact:true}).tap();
    const index=await panel.locator('fieldset').count();
    await panel.getByLabel('Type for item '+index,{exact:true}).selectOption(kind);
    await panel.getByLabel('Description for item '+index,{exact:true}).fill(description);
    await panel.getByLabel('Amount for item '+index,{exact:true}).fill(amount);
    await panel.getByLabel('Reference for item '+index,{exact:true}).fill(reference);
  }
  try{
    opened=true;
    if(driver)await button('PAY').tap();
    else{
      await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
      await page.getByRole('heading',{name:/My drivers/i}).waitFor();
      await page.getByTestId('today-driver').filter({hasText:driverName}).tap();
      await button('Settlements').tap();
    }
    await page.locator('button[data-unread]').filter({hasText:'Jan 4'}).tap();
    if(!denied)await button('View settlement PDF').tap();
    const pdf=page.getByRole('dialog');
    await pdf.getByRole('img',{name:'Page 1 of 1'}).waitFor();
    await fits();
    assert.equal(await pdf.getByRole('link',{name:'Save PDF'}).getAttribute('download'),draft.file_name);
    if(driver){
      assert.equal(await button('Edit draft costs').count(),0);
      await pdf.getByRole('button',{name:'Close',exact:true}).tap();
      await page.getByText('ELD setup: Fixture device setup [TEST-ELD]',{exact:true}).waitFor();
      assert.equal(await button('Edit draft costs').count(),0);assert.deepEqual(getCalls,[]);assert.deepEqual(posts,[]);
      await capture('driver-read-only');
    }else{
      await pdf.getByRole('button',{name:'Edit draft costs',exact:true}).tap();
      await panel.waitFor();
      if(denied){
        await panel.getByText('This issued settlement is available for viewing only.',{exact:true}).waitFor();
        assert.equal(await panel.locator('fieldset').count(),0);assert.equal(await button('+ Add item').count(),0);
        assert.deepEqual(posts,[]);assert.equal(getCalls.length,1);
        await capture('issued-history');
      }else{
        await panel.getByRole('button',{name:'+ Add item',exact:true}).waitFor();
        assert.equal(posts.length,0,'Opening the editor never creates a charge');
        await add('eld','Fixture device setup','125.50',' ELD  ONE ');
        await add('credit','Fixture repayment','25.00','');
        const revised=panel.locator('dl > div').filter({hasText:'Revised driver pay'});
        assert.match(await revised.innerText(),/\$509\.50/);
        await panel.getByLabel('Amount for item 1',{exact:true}).fill('1000.00');
        assert.match(await revised.innerText(),/-\$365\.00/,'Negative net keeps its sign');
        await panel.getByLabel('Amount for item 1',{exact:true}).fill('125.50');
        await panel.getByRole('button',{name:'Remove item 2',exact:true}).tap();
        assert.match(await revised.innerText(),/\$484\.50/);
        await panel.getByRole('button',{name:'Undo removal',exact:true}).tap();
        assert.match(await revised.innerText(),/\$509\.50/);
        await fits();
        await capture('admin-editor');
        await panel.getByRole('button',{name:'Save draft costs',exact:true}).evaluate(el=>{el.click();el.click();});
        await panel.getByText(/Save status is unconfirmed/).waitFor();
        assert.equal(posts.length,1);assert.equal(applied,1);
        assert.equal(await panel.getByLabel('Amount for item 1',{exact:true}).inputValue(),'125.50');
        assert.ok(await panel.getByLabel('Amount for item 1',{exact:true}).isDisabled());
        await capture('admin-preserved-retry');
        await panel.getByRole('button',{name:'Retry same save',exact:true}).tap();
        await page.getByRole('status').filter({hasText:'Draft costs saved · Driver pay $509.50'}).waitFor();
        assert.equal(posts.length,2);assert.equal(applied,1);assert.deepEqual(posts[0],posts[1]);
        assert.equal(model.extras[0].reference,'ELD ONE');
        await button('Edit draft costs').tap();
        await panel.getByLabel('Amount for item 1',{exact:true}).waitFor();
        await add('drug_test','Fixture screening','60.00');
        injectConcurrent=true;
        await panel.getByRole('button',{name:'Save draft costs',exact:true}).tap();
        await panel.getByRole('button',{name:'Check saved draft',exact:true}).waitFor();
        assert.equal(await panel.getByLabel('Amount for item 3',{exact:true}).inputValue(),'60.00');
        await panel.getByRole('button',{name:'Check saved draft',exact:true}).tap();
        await panel.getByText(/Saved by another editor · -\$10\.00/).waitFor();
        await panel.getByRole('button',{name:'Merge my changes with saved items',exact:true}).tap();
        assert.equal(await panel.locator('fieldset').count(),4);
        assert.equal(await panel.getByLabel('Description for item 3',{exact:true}).inputValue(),'Saved by another editor');
        assert.equal(await panel.getByLabel('Description for item 4',{exact:true}).inputValue(),'Fixture screening');
        assert.match(await revised.innerText(),/\$439\.50/);
        await capture('admin-merged-costs');
        await panel.getByRole('button',{name:'Save draft costs',exact:true}).tap();
        await page.getByRole('status').filter({hasText:'Draft costs saved · Driver pay $439.50'}).waitFor();
        assert.equal(applied,2);assert.equal(posts.length,4);assert.equal(model.extras.length,4);
        assert.notEqual(posts[3].requestId,posts[2].requestId);assert.equal(posts[3].revision,2);
        await button('View settlement PDF').tap();
        await pdf.getByRole('img',{name:'Page 1 of 1'}).waitFor();
        assert.equal(await pdf.getByRole('link',{name:'Save PDF'}).getAttribute('download'),'Fixture-Settlement-r3.pdf');
        await capture('admin-regenerated-pdf');
        await pdf.getByRole('button',{name:'Close',exact:true}).tap();
        await button('Open Amazon report').tap();
        await pdf.getByRole('img',{name:'Page 1 of 1'}).waitFor();
        assert.equal(await pdf.getByRole('link',{name:'Save PDF'}).getAttribute('download'),report.file_name);
        assert.equal(digest(bytesById.get(reportId)),report.sha256,'Original Amazon report remains unchanged');
        assert.ok(downloads.includes(reportId));
        await fits();
      }
    }
    assert.deepEqual(unexpected,[]);environment.check();
    reports.push({scenario:driver?'driver read only':denied?'issued history denied':'admin draft costs',width,status:'passed',
      reads:getCalls.length,postAttempts:posts.length,appliedSaves:applied,draftRevision:model.revision,netCents:model.netCents,screenshots});
    console.log('PASS Relay extra costs '+(driver?'driver read only':denied?'issued history denied':'admin add, undo, retry, merge and source PDF')+' '+width+'px');
  }catch(error){console.error(await page.locator('body').innerText(),{posts:posts.length,applied,getCalls:getCalls.length,unexpected});throw error;}
  finally{await environment.context.close();}
}

const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,
  args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
  await run(browser);
  await run(browser,{width:320,denied:true});
  await run(browser,{width:320,driver:true});
  if(outputDir)await writeFile(outputDir+'/report.json',JSON.stringify({status:'passed',synthetic:true,origin,scenarios:reports},null,2)+'\n');
}finally{await browser.close();}
