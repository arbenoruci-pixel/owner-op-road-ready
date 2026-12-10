// Synthetic $3,600 regression: every account call is intercepted. No real
// mailbox, billing update, document upload, or email submission is permitted.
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
  'rr_pickup_attachments','rr_pickup_mail_status']);

async function scenario(browser,{state,saved,width=390,laterReceipt=false,noDraft=false}){
  let billing={load_id:load.id,status:'invoiced',revision:1,source:'outlook',invoice_number:'NEX-31436-17550',
    invoice_total_cents:360000,invoiced_at:stamp,paid_at:null,can_edit:true,firstlineDelivery:state,canConfirmDelivery:state!=='received'};
  const docs=[pod,rate,...(saved?[invoice]:[])],unexpected=[];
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
    if(!['GET','HEAD'].includes(req.method())&&!allowed.has(name)){
      unexpected.push(req.method()+' '+url.pathname);return route.abort();
    }
    if(name==='rr_company_billing_status')return reply([billing]);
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
  const label=state==='received'?'Received by FirstLine':state==='failed'?'Delivery failed':'Waiting for FirstLine';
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
      console.log('Passed saved $3,600 invoice with no POD invoice draft; original PDF remains directly accessible.');
      return;
    }
    await button('Open invoice').tap();
    const review=page.getByRole('region',{name:'Freight invoice drafts'});
    await review.getByText('$3,600.00',{exact:true}).waitFor();
    assert.equal(await button('Send to FirstLine').count(),0,'Existing submission never opens the new-invoice API send.');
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
      if(state!=='failed'){
        assert.equal(await button('Prepare email with saved PDF').count(),0,'Pending/received preserve view/download without a resend CTA.');
      }else{
        if(laterReceipt)billing={...billing,firstlineDelivery:'received',canConfirmDelivery:false};
        await button('Prepare email with saved PDF').tap();
        if(laterReceipt){
          await review.getByText('FirstLine status changed. Refresh the invoice before sending.',{exact:true}).waitFor();
          assert.equal(await button('Share invoice PDF').count(),0);
        }else{
          await button('Share invoice PDF').waitFor();
          assert.equal(await review.getByLabel('FirstLine email',{exact:true}).inputValue(),'ffg@firstlinefundinggroup.com');
          await button('Share invoice PDF').tap();
          await page.waitForFunction(()=>Boolean(window.savedInvoiceShare));
          const share=await page.evaluate(()=>window.savedInvoiceShare);
          assert.equal(share.files.length,1);
          assert.equal(share.files[0].name,'NEX-31436-17550.pdf');
          assert.deepEqual(Buffer.from(share.files[0].bytes),bytes,'File sharing preserves all issued invoice pages.');
          assert.match(share.title,/31436-17550/);
        }
      }
    }
    assert.deepEqual(unexpected,[],'Reopening/sharing cannot send through the API or alter financial records.');
    assert.equal(billing.status,'invoiced');assert.equal(billing.invoice_total_cents,360000);assert.equal(billing.revision,1);
    const dims=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(dims[1]<=dims[0]+1,'No horizontal overflow at '+width+'px');
    if(process.env.COMPANY_SCREENSHOTS){
      await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,`saved-invoice-${state}-${saved?'file':'missing'}-${width}${laterReceipt?'-receipt':''}.png`),fullPage:true});
    }
    fixture.check();
    console.log('Passed saved $3,600 invoice',state,saved?'file':'missing',width,laterReceipt?'later receipt':'');
  }catch(error){console.error(await page.locator('body').innerText(),{unexpected,state,saved,width});throw error;}
  finally{await context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const cases=[{state:'pending',saved:false},{state:'pending',saved:true},{state:'received',saved:true,width:320},
    {state:'failed',saved:true},{state:'failed',saved:true,laterReceipt:true},{state:'pending',saved:true,noDraft:true}];
  for(const options of process.env.SAVED_INVOICE_CASE==='legacy'?cases.filter(item=>item.noDraft):cases)await scenario(browser,options);
}finally{await browser.close();}
