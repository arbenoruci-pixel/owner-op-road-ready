// The fixture permits only loopback navigation and intercepts all account traffic.
// No real mailbox, stored document or billing record is used.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {invoiceEmailCheckMs} from '../../app/operator/invoiceEmailHandoff.js';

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
const correctedPod=await source(507,'pod','POD-corrected.pdf',520,
  ['Corrected proof of delivery','Load #7314','Signed by Fixture Receiver']);
const rate=await source(502,'ratecon','ratecon.pdf',480,['Rate confirmation','Load #7314','Total Carrier Pay $3,900.00']);
const manual=await source(506,'ratecon','rate-original.pdf',480,['Rate confirmation','Load #7314','Carrier compensation per agreement']);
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
// Image-only original. The OCR engine is stubbed, the invoice reader, PDF
// generation, matching and preview use the real application code.
async function scannedRate(page,conflicting){
  const image=await page.evaluate(conflict=>{
    const lines=['Rate confirmation','Load #7314','Total Carrier Pay $3,900.00'];
    if(conflict)lines.push('Total Carrier Pay $4,900.00');
    const canvas=document.createElement('canvas');
    canvas.width=480;canvas.height=720;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,480,720);ctx.fillStyle='black';ctx.font='16px sans-serif';
    lines.forEach((line,i)=>ctx.fillText(line,12,32+i*32));
    window.Tesseract={createWorker:async()=>({
      async setParameters(){},async terminate(){},
      async recognize(){
        const rows=lines.map((line,i)=>[5,1,1,1,i+1,1,12,32+i*32,300,16,98,line].join('\t'));
        return {data:{text:lines.join('\n'),confidence:98,tsv:['header',...rows].join('\n')}};
      }
    })};
    return canvas.toDataURL().split(',')[1];
  },conflicting);
  const pdf=await PDFDocument.create(),photo=await pdf.embedPng(Buffer.from(image,'base64'));
  pdf.addPage([480,720]).drawImage(photo);
  const bytes=Buffer.from(await pdf.save());
  return {...rate,bytes,doc:{...rate.doc,byte_size:bytes.length,sha256:sha(bytes)}};
}
function invoiceDraft(pod){
  const proofs=[{delivery:1,document_id:pod.doc.id}];
  return {load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,driver_name:'Fixture driver',
    draft_id:id(620),status:'ready',updated_at:stamp,gross_cents:load.gross_cents,blocking_reasons:[],invoice_number:null,
    deliveries:{total:1,covered:proofs,assignments:proofs,missing:[]},notifications:[{document_id:pod.doc.id,
      file_name:pod.doc.file_name,status:'accepted',review_status:'APPROVED',verified_for_billing:true,addendum:false,
      sha256:pod.doc.sha256,received_at:stamp}]};
}

async function checkSubmission(body,payer,pod,currentRate){
  const withReceipt=['carrier','broker'].includes(payer);
  const sources=withReceipt?[currentRate,pod,receipt]:[currentRate,pod];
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
  const email=payer.startsWith('email-'),corrected=payer==='email-share';
  if(email){
    await page.clock.install({time:new Date()});
    await page.evaluate(supported=>{
      window.fixtureInvoiceShares=[];
      window.fixtureInvoiceShareMode='cancel';
      window.fixtureInvoiceGesture=false;
      window.fixtureInvoiceHidden=false;
      window.fixtureDraftLinks=[];
      window.open=()=>({opener:null,closed:false,document:{title:'',body:{textContent:''}},
        close(){this.closed=true;},location:{replace:url=>window.fixtureDraftLinks.push(url)}});
      Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.fixtureInvoiceHidden});
      document.addEventListener('click',()=>{
        window.fixtureInvoiceGesture=true;
        setTimeout(()=>{window.fixtureInvoiceGesture=false;},0);
      },true);
      Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>supported&&files?.length>0});
      Object.defineProperty(navigator,'share',{configurable:true,value:payload=>{
        window.fixtureInvoiceShares.push({...payload,sameGesture:window.fixtureInvoiceGesture});
        return window.fixtureInvoiceShareMode==='cancel'
          ?Promise.reject(new DOMException('Fixture sharing canceled','AbortError')):Promise.resolve();
      }});
    },payer!=='email-fallback');
  }
  const pod=payer==='scan'?await scannedProof(page):textPod;
  const draft=invoiceDraft(pod);
  const currentRate=payer.startsWith('ocr')?await scannedRate(page,payer==='ocr-conflict'):
    payer==='correction'?amended:payer==='mismatch'?other:payer==='manual'?manual:rate;
  const withReceipt=['broker','carrier','cleared'].includes(payer);
  const selectedReceipt=payer==='cleared'?{...receipt,doc:{...receipt.doc,file_name:'additional-document.pdf'}}:receipt;
  const files=withReceipt?[pod,currentRate,selectedReceipt]:[pod,currentRate];
  const reads=new Set(),requests=[],draftRequests=[],unexpected=[],resolutions=[];
  let validationChecks=0,scanRevision=corrected?1:0;
  let holdValidation=false;
  const pendingValidations=[];
  let signalValidationHeld;
  const validationHeld=new Promise(resolve=>{signalValidationHeld=resolve;});
  const claimId=id(996),sent=payer==='review';
  const reference=sent?'QA-Sent-Items-7314':'QA-Outlook-Declined-7314';
  const review=sent||payer==='declined';
  const button=name=>page.getByRole('button',{name,exact:true});
  const tap=name=>button(name).tap();
  async function waitingForReceipt(){
    const waiting=page.getByText('Waiting for FirstLine',{exact:true});
    await waiting.waitFor();
    assert.equal(await waiting.getAttribute('data-tone'),'amber');
    assert.equal(await page.getByRole('link',{name:'Open Hotmail',exact:true}).getAttribute('href'),'https://outlook.live.com/mail/0/inbox');
    assert.match(await waiting.locator('..').innerText(),/FirstLine receipt or an Undeliverable/);
    for(const action of ['Send to FirstLine','Confirm send','Save delivery evidence'])assert.equal(await button(action).count(),0);
    await screenshot('waiting-for-receipt');
  }
  async function screenshot(step){
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow at '+step+' on '+width+'px.');
    if(shots)await page.screenshot({path:join(shots,'invoice-'+payer+'-'+step+'.png'),fullPage:true});
  }
  async function enabled(label){
    await page.waitForFunction(label=>Array.from(document.querySelectorAll('button')).some(button=>
      button.textContent.trim()===label&&!button.disabled),label);
    return button(label);
  }
  async function inspectManualPdf(bytes){
    const packet=await PDFDocument.load(bytes);
    assert.match(packet.getSubject(),/^Invoice NEX-7314 \| \d{4}-\d{2}-\d{2} \| USD cents 390000$/);
    assert.deepEqual(packet.getPages().map(p=>p.getWidth()),[612,rate.width,corrected?correctedPod.width:pod.width],
      'Manual delivery contains exactly the invoice, current rate con and reviewed POD.');
    assert.equal(sha(pod.bytes),pod.doc.sha256,'Manual delivery preserves the original POD bytes.');
    assert.equal(sha(rate.bytes),rate.doc.sha256,'Manual delivery preserves the original rate confirmation.');
  }
  async function sharedPacket(index){
    return page.evaluate(async index=>{
      const shared=window.fixtureInvoiceShares[index];
      if(!shared)return null;
      const file=shared.files[0],bytes=new Uint8Array(await file.arrayBuffer());
      return {name:file.name,type:file.type,title:shared.title,text:shared.text,sameGesture:shared.sameGesture,
        bytes:Array.from(bytes),files:await Promise.all(shared.files.map(async file=>({name:file.name,type:file.type,bytes:Array.from(new Uint8Array(await file.arrayBuffer()))})))};
    },index);
  }
  async function visibility(hidden){
    await page.evaluate(hidden=>{
      window.fixtureInvoiceHidden=hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
  }
  async function manualDelivery(){
    const beforeOpening=validationChecks;
    holdValidation=payer==='email-timeout';
    assert.ok(await button('Email it myself').isEnabled(),'The manual action guides required review instead of leaving a disabled dead end.');
    await tap('Email it myself');
    if(corrected){
      const dialog=page.getByRole('dialog');
      await dialog.getByRole('img',{name:'Page 3 of 3',exact:true}).waitFor({timeout:30000});
      await dialog.getByRole('button',{name:'Close',exact:true}).tap();
      await dialog.waitFor({state:'hidden'});
      const review=page.getByRole('checkbox',{name:'I checked the corrected pages.',exact:true});
      assert.equal(await review.isChecked(),false,'Opening the corrected packet must not approve it.');
      assert.ok(!await button('Share selected files').count()||await button('Share selected files').isDisabled());
      await review.check();
    }
    const panel=page.getByRole('region',{name:'Email invoice yourself',exact:true});
    await panel.waitFor();
    if(payer==='email-timeout'){
      await page.getByText('Checking current documents…',{exact:true}).waitFor();
      await validationHeld;
      await page.clock.fastForward(20001);
      await panel.getByRole('alert').waitFor();
      assert.ok(await button('Share selected files').isDisabled(),'A timed-out check cannot open an unchecked packet.');
      const late=page.waitForResponse(response=>response.url().endsWith('/rpc/rr_company_billing_status')&&
        response.request().method()==='POST');
      holdValidation=false;
      assert.equal(pendingValidations.length,1,'Only one validation request is pending.');
      for(const resume of pendingValidations.splice(0))resume();
      await late;
      assert.ok(await button('Share selected files').isDisabled(),'A late response cannot revive an expired validation attempt.');
      await tap('Recheck documents');
    }
    await enabled(payer==='email-fallback'?'Download full packet PDF':'Share selected files');
    await screenshot('manual-ready');
    assert.ok(validationChecks>beforeOpening,'Opening manual delivery freshly checks current billing and evidence.');
    if(payer==='email-share'){
      const before=validationChecks;
      await tap('Share selected files');
      await page.getByText(/Sharing canceled/).waitFor();
      const first=await sharedPacket(0);
      assert.ok(first?.sameGesture,'Native share starts in the actual tap, without awaiting another validation.');
      assert.equal(validationChecks,before,'The final share action never substitutes a hidden check for opening.');
      assert.equal(first.name,'NEX-7314-Invoice.pdf');
      assert.equal(first.files.length,3);
      assert.deepEqual(Buffer.from(first.files[1].bytes),rate.bytes);
      assert.deepEqual(Buffer.from(first.files[2].bytes),correctedPod.bytes);
      assert.equal((await PDFDocument.load(Buffer.from(first.bytes))).getPageCount(),1);
      assert.equal(first.type,'application/pdf');
      assert.match(first.title,/Invoice NEX-7314/);

      await enabled('Download full packet PDF');
      const [download]=await Promise.all([page.waitForEvent('download'),tap('Download full packet PDF')]);
      const downloaded=await readFile(await download.path());
      await inspectManualPdf(downloaded);
      await page.evaluate(()=>{window.fixtureInvoiceShareMode='resolve';});
      await enabled('Share selected files');
      await tap('Share selected files');
      assert.equal(await page.evaluate(()=>window.fixtureInvoiceShares.length),2,'One retry opens sharing once.');
      const second=await sharedPacket(1);
      assert.ok(second.sameGesture);
      assert.equal(sha(Buffer.from(second.bytes)),sha(Buffer.from(first.bytes)));
      assert.deepEqual(second.files,first.files,'Retry preserves each selected file exactly.');
    }else if(payer==='email-fallback'){
      assert.equal(await button('Share selected files').count(),0);
      const [download]=await Promise.all([page.waitForEvent('download'),tap('Download full packet PDF')]);
      assert.equal(download.suggestedFilename(),'NEX-7314.pdf');
      await inspectManualPdf(await readFile(await download.path()));
      assert.equal(await button('Open email · Attach PDF manually').count(),0,'The text-only email handoff is removed.');
      assert.ok(await button('Open Outlook with attachments').isEnabled());
      assert.ok(await panel.isVisible(),'Download keeps the real draft and recovery options available.');
      assert.ok(await button('Download full packet PDF').isVisible());
      assert.ok(await button('Send to FirstLine').isVisible(),'The existing API send option remains available.');
      assert.equal(await page.getByText('Finish in your email app',{exact:true}).count(),0,
        'A mailto navigation alone does not prove that an email app opened.');
      assert.equal(await page.evaluate(()=>window.fixtureInvoiceShares.length),0);
    }else if(payer==='email-draft'){
      const attachments=page.getByRole('group',{name:'Email attachments',exact:true});
      const invoiceChoice=attachments.getByRole('checkbox',{name:/^Invoice/});
      assert.ok(await invoiceChoice.isChecked());assert.ok(await invoiceChoice.isDisabled());
      const rateChoice=attachments.getByRole('checkbox',{name:/^Rate confirmation/});
      assert.ok(await rateChoice.isChecked(),'The rate confirmation is included by default.');
      await rateChoice.uncheck();
      await tap('Open Outlook with attachments');
      const connect=page.getByRole('link',{name:'Enable Outlook drafts',exact:true});
      await connect.waitFor();
      assert.match(await connect.getAttribute('href'),/rr-outlook-sender\/connect\?drafts=1$/);
      assert.equal(await page.getByRole('link',{name:'Open saved Outlook draft',exact:true}).count(),0);
      await enabled('Open Outlook with attachments');
      await tap('Open Outlook with attachments');
      const saved=page.getByRole('link',{name:'Open saved Outlook draft',exact:true});
      await saved.waitFor();
      assert.equal(await saved.getAttribute('href'),'https://outlook.live.com/mail/0/deeplink/compose/fixture');
      assert.deepEqual(await page.evaluate(()=>window.fixtureDraftLinks),['https://outlook.live.com/mail/0/deeplink/compose/fixture']);
      assert.ok(await rateChoice.isDisabled(),'A prepared draft retains its exact attachment selection.');
      assert.equal(draftRequests.length,2,'The explicit retry reuses the same prepared files after connection.');
      assert.deepEqual(draftRequests[0],draftRequests[1]);
      await screenshot('outlook-draft-ready');
    }else if(payer==='email-stale'){
      const beforeTimer=validationChecks;
      const renewal=page.waitForResponse(response=>response.url().endsWith('/rpc/rr_company_billing_status')&&
        response.request().method()==='POST');
      await page.clock.fastForward(invoiceEmailCheckMs+1);
      await renewal;
      await enabled('Share selected files');
      assert.ok(validationChecks>beforeTimer,'The freshness deadline renews explicitly before the next native action.');
      const beforeReturn=validationChecks;
      await visibility(true);
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(button=>
        button.textContent.trim()==='Share selected files'&&button.disabled));
      assert.ok(await button('Share selected files').isDisabled(),'Leaving the app invalidates the prepared handoff.');
      const resumed=page.waitForResponse(response=>response.url().endsWith('/rpc/rr_company_billing_status')&&
        response.request().method()==='POST');
      await visibility(false);
      await resumed;
      await enabled('Share selected files');
      assert.ok(validationChecks>beforeReturn,'Returning to MyLoad rechecks current evidence automatically.');
      scanRevision=1;
      await visibility(true);
      await visibility(false);
      await page.getByRole('alert').filter({hasText:/invoice or a document changed/i}).waitFor();
      assert.ok(await button('Share selected files').isDisabled(),'Changed source revisions block a stale native share.');
      assert.equal(await page.evaluate(()=>window.fixtureInvoiceShares.length),0);
    }else{
      await tap('Share selected files');
      await page.getByText(/Sharing canceled/).waitFor();
      assert.ok((await sharedPacket(0))?.sameGesture,'Explicit retry restores the immediate native action after timeout.');
    }
    assert.deepEqual(requests,[],'Manual opening, cancellation, downloading and retry never submit an invoice.');
    assert.deepEqual(resolutions,[],'Manual handoffs never mark billing or reconcile a send.');
    assert.deepEqual(unexpected,[],'No unapproved data mutation or external request occurred.');
    assert.equal(await page.getByText('Waiting for FirstLine',{exact:true}).count(),0);
    fixture.check();
    console.log('PASS manual invoice',payer,width,'px. Verified original bytes, direct native action and no submission.');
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
    if(name==='rr_pickup_mail_status'){
      assert.deepEqual(req.postDataJSON(),{p_load_id:load.id,p_stop_key:stops[0].key});
      return reply({status:'unavailable',reason:'Missing broker email.',loadNumber:load.load_number,
        recipient:null,cc:null,documentIds:[]});
    }
    if(name==='rr_company_billing_status'){
      validationChecks++;
      if(holdValidation){
        signalValidationHeld();
        await new Promise(resolve=>pendingValidations.push(resolve));
      }
      return reply([{load_id:load.id,status:'none',revision:0,invoice_number:null,
        source:'none',can_edit:true,invoiced_at:null,paid_at:null}]);
    }
    if(email&&name==='rr_company_scan_read'){
      const args=req.postDataJSON();
      if(args.p_document_id!==pod.doc.id)return reply({revision:0,corrected:false});
      if(!corrected)return reply({revision:scanRevision,corrected:false});
      if(args.p_index!=null){
        assert.equal(args.p_revision,1);assert.equal(args.p_index,0);
        return reply({body:correctedPod.bytes.toString('base64')});
      }
      return reply({revision:scanRevision,corrected:true,bytes:correctedPod.bytes.length,sha256:sha(correctedPod.bytes)});
    }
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
    if(req.method()==='POST'&&path==='/functions/v1/rr-company-invoice-draft'){
      assert.ok(['email-draft','send-failed'].includes(payer));
      const body=req.postDataJSON();draftRequests.push(body);
      assert.deepEqual(body.attachments.map(item=>item.kind),payer==='send-failed'?['invoice','ratecon','pod']:['invoice','pod']);
      assert.equal(body.sources.length,2,'Unchecking ratecon does not remove its freshness evidence.');
      const invoice=await PDFDocument.load(Buffer.from(body.attachments[0].base64,'base64'));
      assert.equal(invoice.getPageCount(),1);
      assert.match(invoice.getSubject(),/USD cents 390000$/);
      if(payer==='send-failed')assert.deepEqual(Buffer.from(body.attachments[1].base64,'base64'),currentRate.bytes);
      assert.deepEqual(Buffer.from(body.attachments.at(-1).base64,'base64'),pod.bytes);
      for(const item of body.attachments)assert.equal(sha(Buffer.from(item.base64,'base64')),item.sha256);
      return route.fulfill({json:draftRequests.length===1&&payer==='email-draft'?{status:'needs_connection'}:
        {status:'ready',attachmentCount:body.attachments.length,webLink:'https://outlook.live.com/mail/0/deeplink/compose/fixture'}});
    }
    if(req.method()==='POST'&&path==='/functions/v1/rr-company-packet-send'){
      assert.match(req.headers().authorization||'',/^Bearer /);
      requests.push(req.postDataJSON());
      return route.fulfill({json:{status:payer==='send-failed'?'retry':'accepted'}});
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
      assert.equal(await button('Send to FirstLine').count(),0);
      assert.equal(await button('Use reviewed rate').count(),0);
      await result.selectOption(sent?'sent':'declined');
      await evidence.fill('short');
      assert.ok(await button('Save Outlook result').isDisabled());
      await evidence.fill(reference);
      await screenshot('resolve');
      const saved=page.waitForResponse(r=>r.url().endsWith('/rpc/rr_company_packet_reconcile')&&r.request().method()==='POST');
      await tap('Save Outlook result');
      await saved;
      if(sent)await waitingForReceipt();
      else await button('Send to FirstLine').waitFor();
      assert.deepEqual(resolutions,[{p_load_id:load.id,p_claim_id:claimId,p_sent:sent,p_reference:reference}]);
      assert.deepEqual(requests,[],'Reconciling an earlier send must not send again.');
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS earlier submission locked, verified with evidence and no resend.',payer);
      return;
    }
    const freight=page.getByLabel('Invoice freight ($)',{exact:true});
    if(payer==='ocr-conflict'){
      await page.getByText(/Different carrier totals found/).waitFor();
      assert.ok(await button('Use reviewed rate').isDisabled());
      assert.equal(await button('Send to FirstLine').count(),0);
      assert.deepEqual(requests,[]);
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS conflicting OCR totals require another review.');
      return;
    }
    if(payer==='mismatch'){
      await page.getByText(/Load number mismatch/).waitFor();
      assert.ok(await freight.isDisabled());
      assert.ok(await button('Use reviewed rate').isDisabled());
      assert.deepEqual(requests,[]);
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS wrong-load rate con blocked before editing or sending.');
      return;
    }
    if(payer==='correction'){
      await page.getByText(/PDF · Page 1 · Total Carrier Pay/i).first().waitFor();
      assert.equal(await freight.inputValue(),'4100.00');
      const verify=page.getByRole('checkbox',{name:/I checked the freight amount/});
      assert.ok(await button('Use reviewed rate').isDisabled());
      assert.equal(await button('Send to FirstLine').count(),0);
      await verify.check();
      await freight.fill('4100.01');
      assert.equal(await verify.isChecked(),false,'Changing freight invalidates the prior confirmation.');
      assert.ok(await button('Use reviewed rate').isDisabled());
      await freight.fill('4100.00');
      await verify.check();
      await screenshot('rate');
      await tap('Use reviewed rate');
    }
    if(payer==='cleared'){
      await page.getByText(/No lumper receipt included/).waitFor();
      await tap('Edit charges');
      assert.equal(await button('We paid').count(),0);
      await tap('Find receipts in PODs & files');
    }
    if(withReceipt){
      await page.getByText(/PDF · Page 1 · Electronic Payment/i).first().waitFor();
      assert.equal(await page.getByLabel('Receipt total ($)',{exact:true}).inputValue(),'147.15');
      assert.equal(await button('Send to FirstLine').count(),0,'Never infer who paid.');
      assert.ok(await button('Update invoice').isDisabled());
      await screenshot('receipt');
      if(payer==='broker'){
        await tap('We paid');
        await button('Edit charges').waitFor();
        assert.match(await page.locator('body').innerText(),/\$4,047\.15/);
        await tap('Edit charges');
      }
      await tap(payer==='broker'?'Broker paid':payer==='carrier'?'We paid':'No lumper');
    }else if(payer!=='correction'){
      await page.getByText(/No lumper receipt included/).waitFor();
      assert.equal(await freight.count(),0,'A verified matching amount goes straight to the invoice.');
      assert.equal(await button('No lumper').count(),0);
      if(payer==='none'){
        await tap('Edit charges');
        await tap('Edit freight');
        assert.equal(await freight.inputValue(),'3900.00');
        await page.getByText(/PDF · Page 1 · Total Carrier Pay/i).first().waitFor();
        await freight.fill('3900.01');
        assert.ok(await button('Use reviewed rate').isDisabled(),'An edited amount requires confirmation.');
        await freight.fill('3900.00');
        await tap('Use reviewed rate');
      }
    }
    await button('Preview invoice & documents').waitFor();
    await screenshot('review');
    assert.equal(requests.length,0,'Generating or editing a draft must not send it.');
    if(email){await manualDelivery();return;}
    const shortcut=payer==='none'||payer==='scan';
    if(shortcut)assert.ok(await button('Send to FirstLine').isEnabled(),'Send invoice must open review on the first tap.');
    await tap(shortcut?'Send to FirstLine':'Preview invoice & documents');
    const dialog=page.getByRole('dialog');
    await dialog.getByRole('img',{name:/^Page 1 of /}).first().waitFor({timeout:30000});
    assert.equal(requests.length,0,'Opening the packet for review must not submit it.');
    await dialog.getByRole('button',{name:shortcut?'Continue to confirmation':'Close',exact:true}).tap();
    await dialog.waitFor({state:'hidden'});
    if(!shortcut)await tap('Send to FirstLine');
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
      await button('Send to FirstLine').waitFor();
      assert.equal(await confirm.count(),0);
      assert.equal(requests.length,0,'Cancel must leave the reviewed packet unsent.');
      await tap('Send to FirstLine');
      await confirm.waitFor();
      assert.equal(requests.length,0,'Returning to confirmation must not send.');
      const [download]=await Promise.all([page.waitForEvent('download'),tap('Save PDF for FirstLine Mobile')]);
      assert.match(download.suggestedFilename(),/7314.*\.pdf$/i);
      const pdf=await PDFDocument.load(await readFile(await download.path()));
      assert.match(pdf.getSubject(),/^Invoice NEX-7314 .* USD cents 390000$/);
      assert.deepEqual(pdf.getPages().map(p=>p.getWidth()),[612,currentRate.width,pod.width]);
      await page.getByText('Upload in FirstLine Mobile',{exact:true}).waitFor();
      assert.equal(await confirm.count(),0);
      assert.equal(await button('Send to FirstLine').count(),0);
      assert.deepEqual(requests,[],'Saving for Mobile must not submit the invoice.');
      await tap('I haven’t submitted it · Go back');
      await tap('Send to FirstLine');
      await confirm.waitFor();
      assert.deepEqual(requests,[]);
    }
    await tap('Confirm send');
    if(payer==='send-failed'){
      await page.getByText('Draft · ready to resend',{exact:true}).waitFor();
      const saved=page.getByRole('link',{name:'Open saved Outlook draft',exact:true});
      assert.equal(await saved.getAttribute('href'),'https://outlook.live.com/mail/0/deeplink/compose/fixture');
      assert.equal(requests.length,1,'Only the original confirmed submission was attempted.');
      assert.equal(draftRequests.length,1,'A rejected send automatically prepares one unsent draft.');
      assert.equal(draftRequests[0].number,requests[0].number);
      assert.equal(draftRequests[0].totalCents,requests[0].totalCents);
      assert.equal(await button('Send to FirstLine').count(),0,'Recovery guides the owner to the unsent draft.');
      assert.equal(await page.getByText('Waiting for FirstLine',{exact:true}).count(),0);
      await checkSubmission(requests[0],payer,pod,currentRate);
      assert.deepEqual(resolutions,[],'Draft recovery does not mark billing or confirm receipt.');
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('PASS rejected invoice automatically recovered as one unsent Hotmail draft with exact reviewed attachments.');
      return;
    }
    await waitingForReceipt();
    assert.equal(requests.length,1,'One confirmation must submit exactly one packet.');
    await checkSubmission(requests[0],payer,pod,currentRate);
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
  const scenarios=[['broker',390],['carrier',375],['none',320],['ocr',375],['ocr-conflict',375],['manual',375],['scan',390],['cleared',390],
    ['correction',390],['mismatch',375],['review',390],['declined',375],['email-share',390],['email-draft',375],['email-fallback',375],['email-stale',320],['email-timeout',375],['send-failed',390]];
  const selected=scenarios.filter(([name])=>!process.env.INVOICE_SCENARIO||name===process.env.INVOICE_SCENARIO);
  assert.ok(selected.length,'INVOICE_SCENARIO must name one of the supported invoice scenarios.');
  for(const [payer,width] of selected)await scenario(browser,payer,width);
}finally{await browser.close();}
