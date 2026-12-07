// The fixture permits only loopback navigation and intercepts all account traffic.
// No real mailbox, stored document or billing record is used.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const {chromium}=playwright.default||playwright;
const mailLimit=2.75*1024*1024;
const shots=process.env.COMPANY_SCREENSHOTS;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const stamp=new Date(Date.now()-86400000).toISOString();
const load={id:id(300),operator_id:id(2),load_number:'7314',broker_name:'Lakeview Freight',gross_cents:390000,
  status:'delivered',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',updated_at:stamp,
  actual_delivery_date:stamp.slice(0,10),final_pod_id:id(501),cancelled_at:null,steps:[],broker_rules:{},
  pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Madison, WI 53703'};

async function source(n,kind,file_name,width,lines){
  const pdf=await PDFDocument.create(),page=pdf.addPage([width,720]);
  lines.forEach((line,i)=>page.drawText(line,{x:35,y:670-34*i,size:15}));
  const bytes=Buffer.from(await pdf.save());
  const doc={id:id(n),load_id:load.id,kind,file_name,mime_type:'application/pdf',is_current:true,is_ready:true,
    operator_visible:true,storage_backend:'database',chunk_count:1,revision:1,byte_size:bytes.length,sha256:sha(bytes)};
  return {doc,bytes,width};
}
const textPod=await source(501,'pod','POD-Delivery-1.pdf',510,['Proof of delivery','Load #7314','Signed by Fixture Receiver']);
const rate=await source(502,'ratecon','ratecon.pdf',480,['Rate confirmation','Load #7314','Total Carrier Pay $3,900.00']);
const amended=await source(504,'ratecon','revised.pdf',480,['Rate confirmation','Load #7314','Total Carrier Pay $4,100.00']);
const other=await source(505,'ratecon','wrong.pdf',480,['Rate confirmation','Load #8117','Total Carrier Pay $3,900.00']);
const receipt=await source(503,'supporting','Lumper receipt.pdf',450,
  ['Lumper receipt','Receipt #LM7314','Electronic Payment $147.15','Balance Due $0.00']);
// A camera-quality JPEG with seeded paper grain. Keep it as an image-only
// sheet so the real compressor can reduce it without flattening native text.
async function scannedProof(page){
  const jpeg=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=2100;canvas.height=2800;
    const ctx=canvas.getContext('2d',{alpha:false});
    const paper=ctx.createImageData(canvas.width,canvas.height);
    let seed=17;
    for(let p=0;p<paper.data.length;p+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      paper.data[p]=paper.data[p+1]=paper.data[p+2]=255-(seed>>>26);
      paper.data[p+3]=255;
    }
    ctx.putImageData(paper,0,0);
    ctx.font='bold 64px sans-serif';
    ctx.fillText('Proof of delivery · Fixture Receiver',80,150);
    return canvas.toDataURL('image/jpeg',.98).split(',')[1];
  });
  const pdf=await PDFDocument.create();
  const photo=await pdf.embedJpg(Buffer.from(jpeg,'base64'));
  pdf.addPage([textPod.width,720]).drawImage(photo,{width:textPod.width,height:720});
  const bytes=Buffer.from(await pdf.save());
  assert.ok(bytes.length>mailLimit,'The original POD alone must exceed the direct email limit.');
  return {...textPod,bytes,doc:{...textPod.doc,byte_size:bytes.length,sha256:sha(bytes)}};
}
function invoiceDraft(pod){
  const proofs=[{delivery:1,document_id:pod.doc.id}];
  return {load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,driver_name:'Fixture driver',
    draft_id:id(620),status:'ready',updated_at:stamp,gross_cents:load.gross_cents,blocking_reasons:[],invoice_number:null,
    deliveries:{total:1,covered:proofs,assignments:proofs,missing:[]},notifications:[{document_id:pod.doc.id,
      file_name:pod.doc.file_name,status:'accepted',review_status:'APPROVED',verified_for_billing:true,addendum:false,
      sha256:pod.doc.sha256,received_at:stamp}]};
}

async function checkSubmission(body,payer,pod){
  const withReceipt=['carrier','broker'].includes(payer);
  const sources=withReceipt?[rate,pod,receipt]:[payer==='correction'?amended:rate,pod];
  assert.equal(body.loadId,load.id);
  assert.equal(body.number,'NEX-7314');
  assert.equal(body.revision,0);
  assert.equal(body.approved,true);
  assert.equal(body.freightCents,payer==='correction'?410000:390000);
  assert.equal(body.grossCents,390000);
  assert.equal(body.totalCents,payer==='carrier'?404715:body.freightCents);
  assert.match(body.date,/^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(body.sources,sources.map(({doc})=>({id:doc.id,sha256:doc.sha256,revision:0})));
  assert.equal(body.receipts.length,withReceipt?1:0);
  if(withReceipt){
    const [row]=body.receipts;
    assert.equal(row.docId,receipt.doc.id);
    assert.equal(row.cents,14715,'Read the electronic payment, not the zero balance.');
    assert.equal(row.payer,payer);
    assert.equal(row.treatment,payer==='carrier'?'reimburse':'records');
  }
  const bytes=Buffer.from(body.pdf,'base64');
  assert.equal(bytes.toString('base64'),body.pdf);
  assert.equal(sha(bytes),body.sha256);
  if(payer==='scan'){
    assert.ok(bytes.length<=mailLimit&&bytes.length<pod.bytes.length,'Send a smaller email copy within the limit.');
    assert.equal(sha(pod.bytes),pod.doc.sha256,'The reviewed source stays unchanged.');
  }
  const packet=await PDFDocument.load(bytes);
  assert.equal(packet.getSubject(),'Invoice NEX-7314 | '+body.date+' | USD cents '+body.totalCents);
  assert.deepEqual(packet.getPages().map(p=>p.getWidth()),[612,...sources.map(s=>s.width)],
    'Send exactly one invoice, then the rate con, signed proof and any selected receipt.');
}

async function scenario(browser,payer,width){
  const fixture=await visit(browser,{width,height:844},{profile:'carrier'});
  const {page,context,stops}=fixture;
  const pod=payer==='scan'?await scannedProof(page):textPod;
  const draft=invoiceDraft(pod);
  const currentRate=payer==='correction'?amended:payer==='mismatch'?other:rate;
  const withReceipt=['broker','carrier','cleared'].includes(payer);
  const selectedReceipt=payer==='cleared'?{...receipt,doc:{...receipt.doc,file_name:'additional-document.pdf'}}:receipt;
  const files=withReceipt?[pod,currentRate,selectedReceipt]:[pod,currentRate];
  const reads=new Set(),requests=[],unexpected=[],resolutions=[];
  const claimId=id(996),sent=payer==='review';
  const reference=sent?'QA-Sent-Items-7314':'QA-Outlook-Declined-7314';
  const review=sent||payer==='declined';
  const button=name=>page.getByRole('button',{name,exact:true});
  const tap=name=>button(name).tap();
  async function screenshot(step){
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow at '+step+' on '+width+'px.');
    if(shots)await page.screenshot({path:join(shots,'invoice-'+payer+'-'+step+'.png'),fullPage:true});
  }
  page.setDefaultTimeout(16000);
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
      return reply(files.map(f=>f.doc).filter(d=>!kinds||kinds.includes(d.kind)));
    }
    if(name==='rr_lease_driver_route')return reply([{...stops[0],doneAt:stamp},
      {...stops[1],doneAt:stamp,pods:[{id:pod.doc.id,name:pod.doc.file_name,original:true}]}]);
    if(name==='rr_company_billing_status')return reply([{load_id:load.id,status:'none',revision:0,invoice_number:null,
      source:'none',can_edit:true,invoiced_at:null,paid_at:null}]);
    if(name==='rr_lease_pod_invoice_drafts')return reply([draft]);
    if(name==='rr_company_invoice_request_status')return reply('eligible');
    if(name==='rr_company_packet_status')return reply(review?
      {status:resolutions.length?(sent?'accepted':'retry'):'review',owner:true,claim_id:claimId,total_cents:390000}:{status:'none',owner:true});
    if(name==='rr_company_packet_reconcile'&&review){
      resolutions.push(req.postDataJSON());
      return reply(true);
    }
    if(name==='rr_lease_download_chunk'||name==='rr_lease_pod_workflow_original'){
      const args=req.postDataJSON(),item=files.find(f=>f.doc.id===args.p_document_id);
      assert.ok(item,'Read only documents for this load.');
      assert.equal(args.p_index,0);
      reads.add(item.doc.id);
      const base64=item.bytes.toString('base64');
      return reply(name==='rr_lease_download_chunk'?base64:{...item.doc,base64});
    }
    if(req.method()!=='GET'&&!['rr_lease_driver_route','rr_company_scan_read','rr_driver_notices','rr_driver_open_terminal_loads',
      'rr_company_my_offices','rr_lease_open_driver_workspace','rr_driver_stop_mail_receipts','rr_lease_step3_pod_status',
      'rr_lease_step3_worklist','rr_lease_step3_company_summary','rr_lease_step3_firstline_proofs','rr_driver_detention_stops',
      'rr_lease_pod_correction_loads','rr_pickup_attachments','rr_pickup_bol_list','rr_driver_bol_mail_status'].includes(name)){
      unexpected.push(name);
      return route.abort();
    }
    return route.fallback();
  });
  await page.route('**/functions/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==='OPTIONS')return route.fulfill({status:204});
    if(req.method()==='POST'&&path==='/functions/v1/rr-company-packet-send'){
      assert.match(req.headers().authorization||'',/^Bearer /);
      requests.push(req.postDataJSON());
      return route.fulfill({json:{status:'accepted'}});
    }
    unexpected.push(path);
    return route.abort();
  });
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await tap('Company control');
    await page.getByTestId('today-driver').filter({hasText:'Fixture driver'}).tap();
    await button(/Load #7314/).tap();
    await page.getByText('Load documents',{exact:true}).waitFor();
    assert.equal(reads.size,0,'Opening the load must not fetch originals.');
    await tap('Generate invoice');
    if(review){
      const result=page.getByLabel('Outlook result',{exact:true});
      const evidence=page.getByLabel('Evidence reference',{exact:true});
      await result.waitFor();
      assert.equal(await button('Send invoice').count(),0);
      assert.equal(await button('Continue to lumper').count(),0);
      await result.selectOption(sent?'sent':'declined');
      await evidence.fill('short');
      assert.ok(await button('Save verified result').isDisabled());
      await evidence.fill(reference);
      await screenshot('resolve');
      const saved=page.waitForResponse(r=>r.url().endsWith('/rpc/rr_company_packet_reconcile')&&r.request().method()==='POST');
      await tap('Save verified result');
      await saved;
      await (sent?page.getByText('Already submitted to FirstLine',{exact:true}):button('Continue to lumper')).waitFor();
      assert.deepEqual(resolutions,[{p_load_id:load.id,p_claim_id:claimId,p_sent:sent,p_reference:reference}]);
      assert.deepEqual(requests,[],'Reconciling an earlier send must not send again.');
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS earlier submission locked, verified with evidence and no resend.',payer);
      return;
    }
    await button('Continue to lumper').waitFor();
    const freight=page.getByLabel('Invoice freight ($)',{exact:true});
    if(payer==='mismatch'){
      await page.getByText(/Load number mismatch/).waitFor();
      assert.ok(await freight.isDisabled());
      assert.ok(await button('Continue to lumper').isDisabled());
      assert.deepEqual(requests,[]);
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS wrong-load rate con blocked before editing or sending.');
      return;
    }
    await page.getByText(/PDF · Page 1 · Total Carrier Pay/i).first().waitFor();
    assert.equal(await freight.inputValue(),payer==='correction'?'4100.00':'3900.00');
    if(payer==='correction'){
      const verify=page.getByRole('checkbox',{name:/I checked the freight amount/});
      assert.ok(await button('Continue to lumper').isDisabled());
      await verify.check();
      await freight.fill('4100.01');
      assert.equal(await verify.isChecked(),false,'Changing freight invalidates the prior confirmation.');
      assert.ok(await button('Continue to lumper').isDisabled());
      await freight.fill('4100.00');
      await verify.check();
    }
    await screenshot('rate');
    await tap('Continue to lumper');
    if(payer==='cleared'){
      assert.equal(await button('We paid').count(),0);
      await tap('Find receipts in PODs & files');
    }
    if(withReceipt){
      await page.getByText(/PDF · Page 1 · Electronic Payment/i).first().waitFor();
      assert.equal(await page.getByLabel('Receipt total ($)',{exact:true}).inputValue(),'147.15');
      assert.ok(await button('Build invoice').isDisabled(),'Never infer the payer from a paid receipt.');
    }
    if(payer==='broker'){
      await tap('We paid');
      await tap('Build invoice');
      await button('Edit charges').waitFor();
      assert.match(await page.locator('body').innerText(),/\$4,047\.15/);
      await tap('Edit charges');
    }
    await tap(payer==='broker'?'Broker paid':payer==='carrier'?'We paid':'No lumper');
    await screenshot('receipt');
    await tap('Build invoice');
    await button('Preview invoice & documents').waitFor();
    await screenshot('review');
    assert.equal(requests.length,0,'Generating or editing a draft must not send it.');
    const shortcut=payer==='none'||payer==='scan';
    if(shortcut)assert.ok(await button('Send invoice').isEnabled(),'Send invoice must open review on the first tap.');
    await tap(shortcut?'Send invoice':'Preview invoice & documents');
    const dialog=page.getByRole('dialog');
    await dialog.getByRole('img',{name:/^Page 1 of /}).first().waitFor({timeout:30000});
    assert.equal(requests.length,0,'Opening the packet for review must not submit it.');
    await dialog.getByRole('button',{name:'Close',exact:true}).tap();
    await dialog.waitFor({state:'hidden'});
    if(!shortcut)await tap('Send invoice');
    const confirm=button('Confirm send');
    await confirm.waitFor();
    assert.equal(requests.length,0,'Ask for confirmation before sending.');
    if(payer==='scan'){
      const checked=page.getByRole('checkbox',{name:'I checked the optimized PDF for legibility.',exact:true});
      await checked.waitFor();
      assert.ok(!await checked.isChecked()&&await confirm.isDisabled(),'Require a fresh review of the optimized copy.');
      await checked.check();
      assert.ok(await confirm.isEnabled());
      assert.equal(requests.length,0,'Checking legibility must not send the packet.');
    }
    if(payer==='none'){
      await tap('Cancel');
      await button('Send invoice').waitFor();
      assert.equal(await confirm.count(),0);
      assert.equal(requests.length,0,'Cancel must leave the reviewed packet unsent.');
      await tap('Send invoice');
      await confirm.waitFor();
      assert.equal(requests.length,0,'Returning to confirmation must not send.');
    }
    await tap('Confirm send');
    await page.getByText(/Accepted by Outlook/).first().waitFor();
    assert.equal(requests.length,1,'One confirmation must submit exactly one packet.');
    await checkSubmission(requests[0],payer,pod);
    assert.ok(reads.has(currentRate.doc.id)&&reads.has(pod.doc.id));
    if(withReceipt)assert.ok(reads.has(receipt.doc.id));
    assert.deepEqual(unexpected,[]);
    fixture.check();
    console.log('PASS invoice wizard',payer,width,'px. Confirmed one simulated submission with verified totals, sources and PDF.');
  }catch(error){
    console.error(await page.locator('body').innerText(),{payer,width,reads,unexpected,submissions:requests.length});
    throw error;
  }finally{await context.close();}
}

if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  for(const [payer,width] of [['broker',390],['carrier',375],['none',320],['scan',390],['cleared',390],
    ['correction',390],['mismatch',375],['review',390],['declined',375]])await scenario(browser,payer,width);
}finally{await browser.close();}
