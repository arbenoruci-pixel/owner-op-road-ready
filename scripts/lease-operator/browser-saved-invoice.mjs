// Synthetic $3,600 regression: every account call is intercepted. No real
// mailbox, document upload, or email submission is permitted. Explicit send and
// "Not received" scenarios record only intercepted, in-memory requests.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3027').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const stamp=new Date(Date.now()-86400000).toISOString();
const office={id:id(12),carrier_user_id:id(11),workspace_kind:'carrier',company_name:'Fixture office',driver_name:'Fixture owner'};
const driver={id:id(2),carrier_user_id:id(11),workspace_kind:'leased',driver_user_id:id(1),company_name:'Fixture carrier',driver_name:'Fixture driver'};
const load={id:id(501),operator_id:driver.id,load_number:'31436-17550',broker_name:'Best Bay fixture',gross_cents:360000,
  status:'delivered',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',steps:[],broker_rules:{},
  updated_at:stamp,pickup_at:stamp,delivery_at:stamp,actual_delivery_date:stamp.slice(0,10),
  pickup_address:'12 Main St, Chicago, IL 60601',delivery_address:'45 State St, Madison, WI 53703',
  pickup_timezone:'America/Chicago',delivery_timezone:'America/Chicago',final_pod_id:id(601),pod_received_at:stamp};
const pdf=await PDFDocument.create();
for(const text of ['Invoice NEX-31436-17550 | Total $3,600.00','Rate confirmation','Signed proof of delivery'])
  pdf.addPage().drawText(text,{x:35,y:700,size:14});
const bytes=Buffer.from(await pdf.save()),hash=createHash('sha256').update(bytes).digest('hex');
const makeDoc=(n,kind,name)=>({id:id(n),load_id:load.id,kind,file_name:name,is_current:true,is_ready:true,
  operator_visible:true,mime_type:'application/pdf',storage_backend:'database',chunk_count:1,byte_size:bytes.length,sha256:hash,revision:1});
const pod=makeDoc(601,'pod','signed.pdf'),rate=makeDoc(602,'ratecon','ratecon.pdf'),invoice=makeDoc(603,'invoice','NEX-31436-17550.pdf');
const draft={load_id:load.id,load_number:load.load_number,driver_name:driver.driver_name,broker_name:load.broker_name,
  draft_id:id(610),gross_cents:360000,status:'ready',updated_at:stamp,invoice_number:null,blocking_reasons:[],
  deliveries:{total:1,covered:[{delivery:1,document_id:pod.id}],assignments:[{delivery:1,document_id:pod.id}],missing:[]},
  notifications:[{document_id:pod.id,file_name:pod.file_name,status:'accepted',review_status:'APPROVED',
    verified_for_billing:true,sha256:hash,addendum:false,received_at:stamp}]};
const allowed=new Set(['rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites',
  'rr_lease_open_driver_workspace','rr_lease_pod_invoice_drafts','rr_lease_driver_route','rr_company_invoice_request_status',
  'rr_company_billing_status','rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads',
  'rr_driver_stop_mail_receipts','rr_lease_pod_correction_loads','rr_driver_detention_stops','rr_lease_download_chunk','rr_company_scan_read',
  'rr_pickup_attachments','rr_pickup_mail_status','rr_company_packet_status','rr_company_invoice_resend_ready',
  'rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status','rr_company_broker_mail_routes',
  'rr_company_resend_invoice_ready','rr_company_saved_domain_resend_state']);

async function scenario(browser,{name,state='pending',saved=true,width=390,noDraft=false,provider='ready',mode='draft',stale=null,owner=true,persisted=false,refreshSent=false,domainState=null}){
  let currentOwner=owner,readinessPresent=persisted;
  const domainEnabled=domainState!==null;
  let domainSendAllowed=false,providerRelease,providerSeen;
  const providerWait=new Promise(resolve=>{providerRelease=resolve;});
  const providerRequested=new Promise(resolve=>{providerSeen=resolve;});
  let billing={load_id:load.id,status:state==='paid'?'paid':'invoiced',revision:1,source:'outlook',invoice_number:'NEX-31436-17550',
    invoice_total_cents:360000,invoiced_at:stamp,paid_at:state==='paid'?stamp:null,can_edit:state!=='paid',
    firstlineDelivery:state==='paid'?null:state,canConfirmDelivery:!['received','paid'].includes(state)};
  const docs=[pod,rate,...(saved?[invoice]:[])],unexpected=[],requests=[],disputes=[],providerSends=[];
  const webLink='https://outlook.live.com/mail/0/deeplink/compose/invoice-fixture',previousClaimId=id(71);
  const fixture=await visit(browser,{width,height:844},{profile:'carrier'});
  const {context,page,stops}=fixture;
  await context.addInitScript(()=>{
    Object.defineProperty(navigator,'canShare',{value:data=>Boolean(data.files?.length)});
    Object.defineProperty(navigator,'share',{value:async data=>{
      window.savedInvoiceShare={title:data.title,text:data.text,files:await Promise.all(data.files.map(async file=>({
        name:file.name,type:file.type,bytes:Array.from(new Uint8Array(await file.arrayBuffer())),
      })))};
    }});
  });
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop(),params=url.searchParams;
    if(req.method()==='OPTIONS')return route.fallback();
    const reply=json=>route.fulfill({json});
    if(name==='rr-company-packet-send'){
      assert.equal(domainEnabled,true);
      assert.equal(domainSendAllowed,true,'Opening a failed invoice must never submit it.');
      assert.equal(currentOwner,true);
      const body=req.postDataJSON();
      assert.deepEqual(body,{mode:'resend_saved',approved:true,loadId:load.id,documentId:invoice.id,
        revision:1,sha256:hash,rate:null});
      providerSends.push(body);providerSeen();
      await providerWait;
      domainState='submitted';
      return reply({status:'submitted'});
    }
    if(name==='rr-company-invoice-draft'){
      const body=req.postDataJSON();requests.push(body);
      assert.equal(currentOwner,true);
      assert.equal(billing.status,'invoiced');
      assert.deepEqual(body,{mode:'resend',loadId:load.id,documentId:invoice.id,revision:1,sha256:hash,approved:true,
        ...(body.previousClaimId?{previousClaimId}: {})});
      if(provider==='previous_sent'&&requests.length===1)return reply({status:'previous_sent',previousClaimId});
      return reply(provider==='ready'||provider==='previous_sent'?{status:'ready',webLink,attachmentCount:1}:{status:provider});
    }
    if(name==='rr_company_reopen_delivery'){
      assert.equal(mode,'dispute','Only the explicit Not received action may record a dispute.');
      const body=req.postDataJSON();disputes.push(body);
      assert.equal(body.p_load_id,load.id);assert.equal(body.p_expected_revision,1);assert.match(body.p_reference,/Owner marked invoice NEX-31436-17550 not received/);
      billing={...billing,firstlineDelivery:'pending',canConfirmDelivery:true};
      return reply(true);
    }
    if(!['GET','HEAD'].includes(req.method())&&!allowed.has(name)){
      unexpected.push(req.method()+' '+url.pathname);return route.abort();
    }
    if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
    if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
    if(name==='rr_company_broker_mail_routes')return reply({watchEnabled:false,brokerEmail:null,settings:{},stale:false});
    if(name==='rr_company_resend_invoice_ready')return reply(domainEnabled);
    if(name==='rr_company_saved_domain_resend_state'){
      assert.deepEqual(req.postDataJSON(),{p_load_id:load.id});
      return reply(domainState||'none');
    }
    if(name==='rr_company_billing_status')return reply([billing]);
    if(name==='rr_company_packet_status')return reply({status:'accepted',owner:currentOwner});
    if(name==='rr_company_invoice_resend_ready')return reply(readinessPresent?[{load_id:load.id,status:'ready',webLink,attachmentCount:1,
      checkedAt:new Date().toISOString(),invoice_number:billing.invoice_number,documentId:invoice.id,sha256:hash,revision:billing.revision}]:[]);
    if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply([office,driver]);
    if(name==='rr_company_pending_admin_invites'||name==='rr_lease_settlements')return reply([]);
    if(name==='rr_pickup_attachments')return reply([]);
    if(name==='rr_pickup_mail_status')return reply({status:'none'});
    if(name==='rr_lease_loads'){
      const rows=['operator_id','id','status'].every(k=>!params.has(k)||params.get(k).includes(load[k]))?[load]:[];
      return route.fulfill({json:req.headers().accept?.includes('vnd.pgrst.object')?rows[0]:rows,
        headers:{'content-range':rows.length?'0-0/1':'*/0'}});
    }
    if(name==='rr_lease_documents'){
      const rows=docs.filter(d=>['load_id','id','kind'].every(k=>!params.has(k)||params.get(k).includes(d[k])));
      return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]:rows);
    }
    if(name==='rr_lease_pod_invoice_drafts')return reply(noDraft?[]:[draft]);
    if(name==='rr_company_invoice_request_status')return reply('invoiced');
    if(name==='rr_lease_driver_route')return reply([{...stops[0],doneAt:stamp,bolFiles:[]},
      {...stops[1],doneAt:stamp,pods:[{id:pod.id,name:pod.file_name,original:true,rejected:false}]}]);
    if(name==='rr_lease_download_chunk')return reply(bytes.toString('base64'));
    return route.fallback();
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const label=state==='paid'?'Paid':state==='received'?'Received by FirstLine':state==='failed'?'Invoice email failed':'Waiting for FirstLine';
  try{
    await page.goto(origin+'/operator?company=1&invoiceLoad='+load.id,{waitUntil:'domcontentloaded'});
    await page.getByRole('region',{name:'Billing',exact:true}).getByText(label,{exact:true}).waitFor();
    if(noDraft){
      await button('View invoice PDF').tap();
      const viewer=page.getByRole('dialog');
      await viewer.getByRole('link',{name:'Download',exact:true}).waitFor();
      const [download]=await Promise.all([page.waitForEvent('download'),viewer.getByRole('link',{name:'Download',exact:true}).tap()]);
      assert.deepEqual(await readFile(await download.path()),bytes);
      await viewer.getByRole('button',{name:'Close',exact:true}).tap();
      assert.deepEqual(unexpected,[]);
      fixture.check();
      console.log('Passed saved $3,600 invoice',name);
      return;
    }
    await button(state==='failed'?'Resend invoice to FirstLine':'Open invoice').tap();
    const review=page.getByRole('region',{name:'Freight invoice drafts'});
    await review.getByText('$3,600.00',{exact:true}).waitFor();
    assert.equal(await button('Send to FirstLine').count(),0,'Existing submission never opens the new-invoice API send.');
    if(state==='failed'&&saved&&owner){
      await button('Close resend options').waitFor();
      if(domainEnabled)assert.equal(await button('Resend invoice').count(),0,'Failed domain recovery opens without a second reveal action.');
      assert.deepEqual(providerSends,[],'Opening recovery sends no invoice.');
      if(domainEnabled)assert.deepEqual(requests,[],'Domain recovery creates no Hotmail draft.');
    }
    if(!saved){
      await review.getByText('The invoice PDF is not saved on this load. Open the original email in Hotmail to retrieve its attachment.',{exact:true}).waitFor();
      assert.equal(await button('View existing invoice').count(),0);
      assert.ok(await review.getByRole('link',{name:'Open Hotmail',exact:true}).count());
    }else{
      await button('View existing invoice').tap();
      await page.getByRole('dialog').waitFor();
      await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).tap();
      const [download]=await Promise.all([page.waitForEvent('download'),button('Download invoice PDF').tap()]);
      assert.equal(download.suggestedFilename(),'NEX-31436-17550.pdf');
      assert.deepEqual(await readFile(await download.path()),bytes,'Download uses the exact previously issued PDF.');
      if(state==='paid'||!owner){
        assert.equal(await button('Resend invoice').count(),0);
        assert.equal(await button('Not received').count(),0);
        assert.deepEqual(requests,[]);
      }else if(mode==='dispute'){
        await button('Not received').evaluate(el=>{el.click();el.click();});
        await review.getByText('Waiting for FirstLine',{exact:true}).waitFor();
        assert.equal(disputes.length,1,'Double tap records one owner dispute.');
        assert.deepEqual(requests,[],'A delivery dispute is separate from an email draft.');
      }else if(domainEnabled){
        if(state!=='failed')await button('Resend invoice').tap();
        assert.equal(await review.getByLabel('FirstLine email',{exact:true}).inputValue(),'ffg@firstlinefundinggroup.com');
        assert.deepEqual(providerSends,[],'Preview, download and opening recovery are read-only.');
        assert.deepEqual(requests,[],'Domain recovery never prepares a Hotmail draft.');
        const send=button('Send invoice to FirstLine');
        if(state==='failed'&&domainState==='none'){
          await send.click({trial:true});
          assert.deepEqual(providerSends,[],'A visible, enabled final action has not sent anything.');
          domainSendAllowed=true;
          await send.evaluate(el=>{el.click();el.click();});
          await providerRequested;
          assert.equal(providerSends.length,1,'Double tap starts exactly one explicit submission.');
          assert.equal(await send.count(),0,'The final action disappears while the provider result is pending.');
          assert.equal(await button('Check resend status').isDisabled(),true);
          providerRelease();
          await review.getByText('Already submitted from docs@nartaexpress.com. Check for FirstLine receipt.',{exact:true}).waitFor();
          assert.equal(await send.count(),0,'A submitted invoice cannot offer a second provider send.');
          assert.equal(providerSends.length,1);
        }else{
          assert.equal(await send.count(),0,'Pending or already reserved/submitted invoices have no send action.');
          const message=domainState==='submitted'?'Already submitted from docs@nartaexpress.com. Check for FirstLine receipt.':
            domainState==='review'?'Existing submission needs verification. Do not send another copy.':'Confirm a failed delivery before resending.';
          await review.getByText(message,{exact:true}).waitFor();
          assert.deepEqual(providerSends,[]);
        }
        assert.equal(await review.getByText('Paid',{exact:true}).count(),0);
        if(state==='failed'){
          const count=providerSends.length;
          await button('Close resend options').tap();
          await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
          await button('Resend invoice').click({trial:true});
          assert.equal(await review.getByLabel('FirstLine email',{exact:true}).count(),0,'A visibility refresh does not reopen intentionally closed recovery.');
          assert.equal(providerSends.length,count);
          await button('Resend invoice').tap();
          await review.getByLabel('FirstLine email',{exact:true}).waitFor();
          assert.equal(providerSends.length,count,'Reopening recovery cannot repeat submission.');
        }
      }else{
        if(state!=='failed')await button('Resend invoice').tap();
        await button('Share by email').waitFor();
        assert.equal(await review.getByLabel('FirstLine email',{exact:true}).inputValue(),'ffg@firstlinefundinggroup.com');
        if(state==='received')await review.getByText('A FirstLine receipt was recorded earlier. Resending creates another copy of the same invoice.',{exact:true}).waitFor();
        if(stale){
          const prepare=button(persisted?'Resend invoice':'Prepare resend in Hotmail');
          await prepare.click({trial:true});
          if(stale==='paid')billing={...billing,status:'paid',firstlineDelivery:null,can_edit:false,canConfirmDelivery:false};
          if(stale==='owner')currentOwner=false;
          // Background verification may revoke access before the tap. An
          // already-disabled control must stay disabled and create no draft.
          await prepare.evaluate(el=>{if(!el.disabled)el.click();});
          await review.getByText('Invoice status or access changed. Refresh before resending.',{exact:true}).waitFor();
          assert.equal(await button('Share by email').isDisabled(),true);
          assert.equal(await review.getByRole('link',{name:'Open draft in Hotmail',exact:true}).count(),0);
          assert.deepEqual(requests,[]);
        }else{
          if(state!=='failed'&&!persisted){
            await button('Prepare resend in Hotmail').click({trial:true});
            await button('Prepare resend in Hotmail').evaluate(el=>{el.click();el.click();});
          }
          if(provider==='previous_sent'){
            await button('Create another resend draft').tap();
          }
          if(provider==='ready'||provider==='previous_sent'||persisted){
            await review.getByText('Draft · ready to resend',{exact:true}).waitFor();
            assert.equal(await review.getByRole('link',{name:'Open draft in Hotmail',exact:true}).getAttribute('href'),webLink);
            assert.equal(requests.length,persisted?0:provider==='previous_sent'?2:1,'One verified draft per action; failed opening prepares once.');
            if(provider==='previous_sent')assert.equal(requests[1].previousClaimId,previousClaimId);
            if(refreshSent){
              readinessPresent=false;
              await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
              await review.getByRole('link',{name:'Open draft in Hotmail',exact:true}).waitFor({state:'hidden'});
              await button('Prepare resend in Hotmail').waitFor();
              assert.equal(await review.getByText('Draft · ready to resend',{exact:true}).count(),0,'Returning from Hotmail clears an obsolete ready link.');
              assert.equal(requests.length,0,'A readiness refresh cannot create a replacement draft automatically.');
            }
          }else{
            if(provider==='needs_connection')await review.getByRole('link',{name:'Connect Hotmail for attachments',exact:true}).waitFor();
            else await review.getByText('Could not confirm the draft. Check Hotmail Drafts, or use the saved PDF below.',{exact:true}).waitFor();
            assert.equal(await review.getByText('Draft · ready to resend',{exact:true}).count(),0,'An unverified draft cannot show ready.');
            assert.equal(await review.getByRole('link',{name:'Open draft in Hotmail',exact:true}).count(),0);
            assert.equal(requests.length,1);
          }
          await button('Share by email').tap();
          await page.waitForFunction(()=>Boolean(window.savedInvoiceShare));
          const share=await page.evaluate(()=>window.savedInvoiceShare);
          assert.equal(share.files.length,1);assert.equal(share.files[0].name,'NEX-31436-17550.pdf');
          assert.deepEqual(Buffer.from(share.files[0].bytes),bytes,'Native fallback preserves the exact original invoice PDF.');
          assert.match(share.title,/31436-17550/);
          assert.doesNotMatch(await review.innerText(),/Invoice sent|Email sent|Sent to FirstLine/);
        }
      }
    }
    assert.deepEqual(unexpected,[],'Recovery can only use its explicitly intercepted send, draft or exact-PDF share path.');
    assert.equal(providerSends.length,domainSendAllowed?1:0);
    assert.equal(billing.status,state==='paid'||stale==='paid'?'paid':'invoiced');assert.equal(billing.invoice_total_cents,360000);assert.equal(billing.revision,1);
    if(mode!=='dispute')assert.deepEqual(disputes,[]);
    const dims=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(dims[1]<=dims[0]+1,'No horizontal overflow at '+width+'px');
    if(process.env.COMPANY_SCREENSHOTS){
      await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,'resend-'+name+'.png'),fullPage:true});
    }
    fixture.check();
    console.log('Passed saved $3,600 invoice',name);
  }catch(error){console.error(await page.locator('body').innerText(),{unexpected,state,saved,width,name,requests,disputes,providerSends});throw error;}
  finally{providerRelease();await context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const cases=[{name:'missing',saved:false},{name:'pending'},{name:'received',state:'received',width:320},
    {name:'failed-auto',state:'failed'},{name:'connection-fallback',provider:'needs_connection'},
    {name:'uncertain-fallback',provider:'review'},{name:'stale-paid',stale:'paid'},{name:'revoked-owner',stale:'owner'},
    {name:'previous-sent',provider:'previous_sent'},{name:'not-received',state:'received',mode:'dispute'},
    {name:'paid',state:'paid'},{name:'staff',owner:false},{name:'persisted-ready',state:'failed',persisted:true},
    {name:'persisted-sent',state:'failed',persisted:true,refreshSent:true},
    {name:'persisted-paid',persisted:true,stale:'paid'},
    {name:'legacy',noDraft:true},
    {name:'domain-failed',state:'failed',domainState:'none',width:320},
    {name:'domain-pending',domainState:'none'},
    {name:'domain-submitted',state:'failed',domainState:'submitted'},
    {name:'domain-review',state:'failed',domainState:'review'}];
  for(const options of process.env.SAVED_INVOICE_CASE?cases.filter(item=>process.env.SAVED_INVOICE_CASE.split(',').includes(item.name)):cases)await scenario(browser,options);
}finally{await browser.close();}
