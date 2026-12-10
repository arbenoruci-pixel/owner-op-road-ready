// Isolated mobile regression. visit() restricts navigation to loopback and intercepts account traffic.
// Exercise saved rates and missing PDFs, including whether a separate POD or date decision is still required.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const stamp=new Date(Date.now()-86400000).toISOString();
const baseLoad={id:id(300),operator_id:id(2),gross_cents:125000,load_number:'007314',broker_name:'Lakeview Freight',
  steps:[],broker_rules:{},status:'assigned',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',updated_at:stamp,
  final_pod_id:id(501),actual_delivery_date:null,pod_received_at:stamp,cancelled_at:null,
  pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Los Angeles, CA 90012'};

async function fixtureFile(n,kind,lines){
  const pdf=await PDFDocument.create(),sheet=pdf.addPage([kind==='pod'?510:480,720]);
  lines.forEach((text,i)=>sheet.drawText(text,{x:36,y:650-i*32,size:15}));
  const bytes=Buffer.from(await pdf.save());
  const doc={id:id(n),load_id:baseLoad.id,kind,file_name:kind+'-'+n+'.pdf',mime_type:'application/pdf',
    is_current:true,is_ready:true,operator_visible:true,storage_backend:'database',chunk_count:1,revision:1,
    byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  return {doc,bytes};
}
const approved=await fixtureFile(501,'pod',['Signed delivery receipt','Load #007314']);
const pending=await fixtureFile(502,'pod',['Earlier delivery copy','Load #007314']);
const rate=await fixtureFile(503,'ratecon',['Rate confirmation','Lakeview Freight','Load #007314','Total Carrier Pay $1,250.00']);
// A broker reference without the word "Load" requires a human identity check.
const manual=await fixtureFile(506,'ratecon',['Rate confirmation','Lakeview Freight','Reference 007314','Total Carrier Pay $1,250.00']);
manual.doc.file_name='semail.pdf';
const handwritten=await fixtureFile(507,'ratecon',['Rate confirmation','Lakeview Freight','Load #007314','Carrier compensation per agreement']);
const wrong=await fixtureFile(504,'ratecon',['Rate confirmation','Lakeview Freight','Load #007315','Total Carrier Pay $1,250.00']);
const invoice=await fixtureFile(505,'invoice',['Invoice NEX-007314','Load #007314','Total $1,250.00']);
const readOnly=new Set(['rr_company_my_offices','rr_lease_open_driver_workspace','rr_driver_notices',
  'rr_driver_open_terminal_loads','rr_driver_stop_mail_receipts','rr_lease_step3_pod_status','rr_lease_step3_worklist',
  'rr_lease_step3_company_summary','rr_lease_step3_firstline_proofs','rr_lease_pod_correction_loads','rr_driver_detention_stops',
  'rr_pickup_bol_list','rr_pickup_attachments','rr_driver_bol_mail_status','rr_company_scan_read']);

async function scenario(browser,width,existing=false){
  const office=await visit(browser,{width,height:width===320?680:812},{profile:'carrier'});
  const {page,stops}=office;
  page.setDefaultTimeout(15000);
  const savedOnly=['saved','changed','edit-date','no-zone','last-pod','preview-rate'].includes(existing);
  const lastPod=existing==='last-pod';
  const load={...baseLoad,final_pod_id:lastPod?null:baseLoad.final_pod_id};
  // Just after midnight in Chicago, still the previous evening at the receiver.
  const doneAt='2025-06-14T06:30:00Z',localDate='2025-06-13',editedDate='2025-06-12';
  const expectedDate=existing==='edit-date'?editedDate:localDate;
  const approveRate='Approve rate con · $1,250.00';
  const proofs=savedOnly?[approved]:[approved,pending];
  const selectedRate=existing==='manual'?manual:existing==='preview-rate'?handwritten:rate;
  const docs=savedOnly?[approved,selectedRate]:[...proofs],writes=[],unexpected=[];
  let readBack=false,staleRead=existing==='stale';
  const coverage=[{delivery:1,document_id:approved.doc.id}];
  const draft={load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,driver_name:'Fixture driver',
    draft_id:id(620),status:'pending_review',updated_at:stamp,gross_cents:null,invoice_number:null,
    blocking_reasons:['Verify the current rate confirmation','Review the pending driver POD','Confirm all delivery stops and the actual delivery date'],
    deliveries:{total:1,covered:coverage,assignments:coverage,missing:[]},
    notifications:proofs.map(({doc},i)=>({document_id:doc.id,file_name:doc.file_name,status:'accepted',addendum:false,
      review_status:i?'PENDING':'APPROVED',verified_for_billing:!i,sha256:doc.sha256,received_at:stamp}))};
  if(lastPod){
    draft.gross_cents=load.gross_cents;
    draft.blocking_reasons.shift();
    draft.deliveries={total:1,covered:[],assignments:[],missing:[1]};
    Object.assign(draft.notifications[0],{review_status:'PENDING',verified_for_billing:false});
  }else if(savedOnly)draft.blocking_reasons=draft.blocking_reasons.filter(r=>r!=='Review the pending driver POD');
  // A previously filed invoice can exist before the office marks the billing row.
  const filed=existing==='filed'||existing==='no-draft';
  if(filed)docs.push(invoice);
  const button=name=>page.getByRole('button',{name,exact:true});
  const tap=name=>button(name).tap();
  async function choose({doc,bytes}){
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),tap('Add rate con')]);
    assert.equal(await picker.element().getAttribute('aria-label'),'Rate confirmation PDF');
    await picker.setFiles({name:doc.file_name,mimeType:doc.mime_type,buffer:bytes});
  }
  async function fits(){
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Unexpected horizontal scroll at '+width+'px');
  }
  await page.route('**/functions/v1/**',route=>{
    unexpected.push(route.request().url());return route.abort();
  });
  await page.route('**/rest/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
    if(req.method()==='OPTIONS')return route.fallback();
    const reply=json=>route.fulfill({json});
    if(req.method()==='GET'&&name==='rr_lease_loads'){
      const status=url.searchParams.get('status');
      if(status&&!status.includes(load.status))return reply([]);
      return route.fulfill({json:url.searchParams.has('id')?load:[load],headers:{'content-range':'0-0/1'}});
    }
    if(req.method()==='GET'&&name==='rr_lease_documents'){
      assert.ok(url.searchParams.get('load_id')?.includes(load.id));
      const kinds=url.searchParams.get('kind');
      const results=docs.map(f=>f.doc).filter(d=>!kinds||kinds.includes(d.kind));
      if(results.some(d=>d.id===selectedRate.doc.id)){
        if(staleRead)return reply(results.map(d=>d.id===selectedRate.doc.id?{...d,sha256:wrong.doc.sha256}:d));
        readBack=true;
      }
      return reply(results);
    }
    if(name==='rr_lease_driver_route')return reply([{...stops[0],doneAt:'2025-06-12T19:00:00Z'},
      {...stops[1],address:load.delivery_address,doneAt,zone:existing==='no-zone'?null:'America/Los_Angeles',
      pods:proofs.map(({doc})=>({id:doc.id,name:doc.file_name,attachedAt:stamp,original:true}))}]);
    if(name==='rr_company_billing_status')return reply([{load_id:load.id,status:'none',revision:0,invoice_number:null,
      source:'none',can_edit:true,invoiced_at:null,paid_at:null}]);
    if(name==='rr_lease_pod_invoice_drafts'){
      if(existing==='no-draft')return reply([]);
      if(existing==='unlisted'&&req.postDataJSON().p_load_id!==load.id)return reply([]);
      return reply([draft]);
    }
    if(name==='rr_company_invoice_request_status')return reply('eligible');
    if(name==='rr_company_packet_status')return reply({owner:true,status:'none'});
    if(name==='rr_company_attach_ratecon'){
      assert.equal(req.method(),'POST');
      assert.match(req.headers().authorization||'',/^Bearer /);
      assert.deepEqual(req.postDataJSON(),{p_load_id:load.id,p_load_number:load.load_number,p_gross_cents:load.gross_cents,
        p_total:1,p_file_name:selectedRate.doc.file_name,p_sha256:selectedRate.doc.sha256,p_base64:selectedRate.bytes.toString('base64')});
      assert.equal(docs.length,2,'Never replace an existing document.');
      writes.push(name);
      docs.push(selectedRate);
      return reply(selectedRate.doc.id);
    }
    if(name==='rr_lease_download_chunk'||name==='rr_lease_pod_workflow_original'){
      const body=req.postDataJSON(),f=docs.find(f=>f.doc.id===body.p_document_id);
      assert.ok(f,'Only filed sources for this load can be opened.');
      assert.equal(body.p_index,0);
      const base64=f.bytes.toString('base64');
      return reply(name==='rr_lease_download_chunk'?base64:{...f.doc,base64});
    }
    if(name==='rr_company_confirm_rate'){
      assert.deepEqual(req.postDataJSON(),{p_load_id:load.id,p_document_id:selectedRate.doc.id,p_sha256:selectedRate.doc.sha256,
        p_gross_cents:load.gross_cents,p_total:1});
      writes.push(name);
      draft.gross_cents=load.gross_cents;
      draft.blocking_reasons.shift();
      return reply(true);
    }
    if(name==='rr_company_confirm_pod'&&lastPod){
      assert.deepEqual(req.postDataJSON(),{p_load_id:load.id,p_document_id:approved.doc.id,p_sha256:approved.doc.sha256,
        p_delivery:1,p_total:1,p_previous_document_id:null});
      writes.push(name);
      Object.assign(draft.notifications[0],{review_status:'APPROVED',verified_for_billing:true});
      draft.deliveries={total:1,covered:coverage,assignments:coverage,missing:[]};
      draft.blocking_reasons.shift();
      load.final_pod_id=approved.doc.id;
      return reply(true);
    }
    if(name==='rr_lease_step3_finalize'){
      const args=req.postDataJSON();
      assert.equal(args.p_load_id,load.id);
      assert.equal(args.p_delivery_date,expectedDate);
      assert.ok(args.p_reason?.trim());
      assert.deepEqual(writes,[lastPod?'rr_company_confirm_pod':'rr_company_confirm_rate']);
      assert.deepEqual(draft.blocking_reasons,['Confirm all delivery stops and the actual delivery date']);
      assert.equal(load.final_pod_id,approved.doc.id);
      writes.push(name);
      Object.assign(load,{status:'delivered',actual_delivery_date:args.p_delivery_date});
      Object.assign(draft,{status:'ready',blocking_reasons:[]});
      return reply({settlement_id:id(888),replay:false});
    }
    if(!['GET','HEAD'].includes(req.method())&&!readOnly.has(name)){
      unexpected.push(name);return route.abort();
    }
    return route.fallback();
  });
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await tap('Company control');
    await page.getByTestId('today-driver').filter({hasText:'Fixture driver'}).tap();
    await tap(/Load #007314/);
    await page.getByText('Load documents',{exact:true}).waitFor();
    const progress=page.getByRole('region',{name:'Trip progress',exact:true});
    const generate=progress.getByRole('button',{name:filed?'Open invoice':'Generate invoice',exact:true});
    await generate.waitFor();
    await generate.locator('svg[aria-hidden="true"] path').first().waitFor({state:'attached'});
    const [r,g,b]=await generate.evaluate(el=>getComputedStyle(el).backgroundColor.match(/[\d.]+/g).map(Number));
    assert.ok(b>r&&b>g,'The invoice action must remain the blue primary action.');
    if(filed){
      await page.getByText('Check submission',{exact:true}).waitFor();
      await progress.getByText('View the saved invoice, documents and FirstLine status.',{exact:true}).waitFor();
      await progress.getByRole('button',{name:'View invoice PDF',exact:true}).waitFor();
      assert.equal(await progress.getByText('Email the office',{exact:true}).count(),0);
      assert.equal(await progress.locator('button').filter({hasText:'Request invoice'}).count(),0);
      await fits();
    }
    if(existing==='late')docs.push(invoice);
    if(existing==='no-draft')await progress.getByRole('button',{name:'View invoice PDF',exact:true}).tap();
    else await generate.tap();
    if(filed||existing==='late'){
      if(existing!=='no-draft')await tap('View existing invoice');
      const viewer=page.getByRole('dialog');
      const download=viewer.getByRole('link',{name:'Download',exact:true});
      await download.waitFor();
      assert.equal(await download.getAttribute('download'),invoice.doc.file_name);
      await viewer.getByRole('button',{name:'Close',exact:true}).tap();
      await viewer.waitFor({state:'hidden'});
      if(existing==='no-draft')await generate.waitFor();
      for(const action of ['Add rate con','Update invoice','Send to FirstLine','Request invoice'])assert.equal(await button(action).count(),0);
      assert.deepEqual(writes,[]);
      assert.deepEqual(unexpected,[]);
      office.check();
      console.log('PASS Existing invoice opens the saved PDF safely, '+existing+', '+width+'px.');
      return;
    }
    await page.getByText(lastPod?'0 of 1 verified':'1 of 1 verified',{exact:true}).waitFor();
    if(savedOnly){
      assert.equal(await button(/^Open POD file /).count(),1);
      for(const absent of ['Add rate con','Attach rate con','Send to FirstLine'])
        assert.equal(await button(absent).count(),0);
      const date=page.getByLabel('Actual delivery date',{exact:true});
      if(lastPod){
        await tap('Review delivery 1');
        const dialog=page.getByRole('dialog');
        await dialog.getByRole('img',{name:/Page 1 of 1/}).waitFor();
        await dialog.getByRole('button',{name:'Close',exact:true}).tap();
        await dialog.waitFor({state:'hidden'});
        assert.deepEqual(writes,[],'Viewing a POD must never approve it.');
        await tap('Approve final POD');
      }else{
        const approve=button(approveRate);
        await approve.waitFor();
        await button('View').waitFor();
        if(existing!=='no-zone'){
          await date.waitFor();
          assert.equal(await date.inputValue(),localDate,'Use the final receiver date, not UTC or Chicago.');
        }
        if(existing==='edit-date')await date.fill(editedDate);
        await fits();
        assert.deepEqual(writes,[],'Opening the invoice must not approve it.');
        staleRead=existing==='changed';
        if(existing==='saved'){
          await (await approve.elementHandle()).waitForElementState('enabled');
          await approve.evaluate(el=>{el.click();el.click();});
        }else if(existing==='preview-rate'){
          await approve.tap();
          const dialog=page.getByRole('dialog');
          await dialog.getByRole('img',{name:/Page 1 of 1/}).waitFor();
          assert.deepEqual(writes,[],'A rate without a readable total must first open the original.');
          await dialog.getByRole('button',{name:approveRate+' · '+localDate,exact:true}).tap();
          await dialog.waitFor({state:'hidden'});
        }else await approve.tap();
      }
      if(staleRead){
        await page.getByRole('alert').filter({hasText:'The load changed. Refresh before approving.'}).waitFor();
        assert.equal(await page.getByText('Rate verified',{exact:true}).count(),0);
        assert.deepEqual(writes,[]);
      }else{
        if(existing==='no-zone'){
          await page.getByText('Rate verified',{exact:true}).waitFor();
          await date.waitFor();
          assert.equal(await date.inputValue(),'','A missing receiver zone requires a manual date.');
          assert.deepEqual(writes,['rr_company_confirm_rate']);
          await date.fill(localDate);
          await tap('Confirm delivery & allocate settlement');
        }
        const packet=page.getByRole('region',{name:'Invoice packet',exact:true});
        await packet.getByText('NEX-007314',{exact:true}).waitFor();
        await packet.getByText('$1,250.00',{exact:true}).first().waitFor();
        await packet.getByText(/1 PDF · 3 pages · Rate con · 1 POD file/).waitFor();
        await button('Send to FirstLine').waitFor();
        await button('Edit charges').waitFor();
        assert.equal(await button('Confirm send').count(),0);
        assert.deepEqual(writes,[lastPod?'rr_company_confirm_pod':'rr_company_confirm_rate','rr_lease_step3_finalize']);
        if(existing==='saved'){
          await tap('Preview invoice & documents');
          const dialog=page.getByRole('dialog');
          await dialog.getByRole('img',{name:/Page 3 of 3/}).waitFor();
          const shapes=await dialog.getByRole('img').evaluateAll(pages=>pages.map(p=>Math.round(p.width*720/p.height)));
          assert.deepEqual(shapes,[556,480,510],'One invoice page, the signed rate, then the approved POD.');
          await dialog.getByRole('button',{name:'Close',exact:true}).tap();
          await dialog.waitFor({state:'hidden'});
          assert.equal(await button('Confirm send').count(),0);
          assert.deepEqual(writes,['rr_company_confirm_rate','rr_lease_step3_finalize']);
        }
        await fits();
      }
      assert.deepEqual(unexpected,[],'Generating and previewing must never send the packet.');
      office.check();
      console.log('PASS single saved rate, '+existing+', '+width+'px.');
      return;
    }
    assert.equal(await button(/^Open POD file /).count(),2);
    await button('Open POD file 2 for delivery 1').getByText('Needs review',{exact:true}).waitFor();
    assert.equal(await button('Use reviewed rate').count(),0);
    assert.deepEqual(writes,[]);
    await fits();
    await choose(wrong);
    await page.getByText('Load number mismatch. Choose the rate confirmation for #'+load.load_number+'.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Attach rate con',exact:true,disabled:false}).count(),0);
    assert.deepEqual(writes,[],'A mismatched file must never be uploaded.');
    await choose(selectedRate);
    await page.getByText('PDF selected',{exact:true}).waitFor();
    await page.getByRole('status').filter({hasText:/Not saved yet.*Attach rate con/i}).waitFor();
    await page.getByText(selectedRate.doc.file_name,{exact:true}).first().waitFor();
    assert.equal(await page.getByText('Missing PDF',{exact:true}).count(),0);
    assert.equal(await page.getByText(/Missing rate confirmation\./).count(),0);
    const attach=button('Attach rate con');
    await attach.waitFor();
    if(existing==='manual'){
      assert.ok(await attach.isDisabled(),'Unverified broker references require review');
      await page.getByText(/Check the box above to enable Attach rate con/).waitFor();
      await tap('Preview rate con');
      const reader=page.getByRole('dialog');
      await reader.getByRole('img',{name:/Page 1 of 1/}).waitFor();
      await reader.getByRole('button',{name:'Close',exact:true}).tap();
      await reader.waitFor({state:'hidden'});
      const review=page.getByRole('checkbox',{name:/I checked the load number and rate/i});
      assert.equal(await review.isChecked(),false,'Opening the preview must not confirm the manual check');
      assert.ok(await attach.isDisabled());
      await review.check();
    }
    await fits();
    assert.deepEqual(writes,[],'Picking the correct file does not confirm attachment.');
    assert.ok(await attach.isEnabled());
    await attach.evaluate(node=>{node.click();node.click();});
    const saved=page.getByRole('status').filter({hasText:'Saved · Rate confirmation · #'+load.load_number});
    if(staleRead){
      await page.getByRole('alert').filter({hasText:/Could not confirm the saved PDF/}).waitFor();
      assert.equal(await saved.count(),0);
      for(const action of ['Add rate con','Attach rate con',approveRate])assert.equal(await button(action).count(),0);
      assert.deepEqual(writes,['rr_company_attach_ratecon']);
      staleRead=false;
      await tap('Check again');
    }
    await saved.getByText('Saved',{exact:true}).waitFor();
    await button(approveRate).waitFor();
    assert.ok(readBack,'The selected rate must be on file before the rate can be checked');
    await saved.getByText(selectedRate.doc.file_name,{exact:true}).waitFor();
    assert.equal(await page.getByText('Rate verified',{exact:true}).count(),0);
    assert.equal(await page.getByText('PDF selected',{exact:true}).count(),0);
    assert.equal(await button('Attach rate con').count(),0);
    assert.deepEqual(writes,['rr_company_attach_ratecon'],'Attaching a file must not approve it.');
    assert.equal(await button('Add rate con').count(),0);
    await tap('View');
    const viewer=page.getByRole('dialog');
    await viewer.getByRole('link',{name:'Download',exact:true}).waitFor();
    await viewer.getByRole('button',{name:'Close',exact:true}).tap();
    await viewer.waitFor({state:'hidden'});
    await tap(approveRate);
    await page.getByText('Rate verified',{exact:true}).waitFor();
    await tap('Open POD file 2 for delivery 1');
    await viewer.getByRole('button',{name:'Close',exact:true}).tap();
    await viewer.waitFor({state:'hidden'});
    await button('Reject').waitFor();
    assert.equal(await button('Use reviewed rate').count(),0);
    assert.equal(await button('Send to FirstLine').count(),0);
    assert.deepEqual(writes,['rr_company_attach_ratecon','rr_company_confirm_rate']);
    assert.deepEqual(unexpected,[]);
    await fits();
    office.check();
    console.log('PASS missing rate con, one covered delivery and a pending POD, '+width+'px',existing||'listed');
  }catch(error){
    console.error(await page.locator('body').innerText(),{width,writes,unexpected});
    throw error;
  }finally{await office.context.close();}
}

const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  for(const width of [375,320])await scenario(browser,width);
  await scenario(browser,375,'saved');
  await scenario(browser,320,'changed');
  await scenario(browser,320,'edit-date');
  await scenario(browser,375,'no-zone');
  await scenario(browser,375,'last-pod');
  await scenario(browser,320,'manual');
  await scenario(browser,375,'stale');
  await scenario(browser,375,'unlisted');
  await scenario(browser,375,'filed');
  await scenario(browser,320,'no-draft');
  await scenario(browser,375,'late');
  await scenario(browser,320,'preview-rate');
}
finally{await browser.close();}
