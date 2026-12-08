// Only a local production build. visit() seeds a fixture user and intercepts external traffic.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const load={id:id(300),operator_id:id(2),gross_cents:390000,load_number:'7314',broker_name:'Lakeview Freight',steps:[],broker_rules:{},
  pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Madison, WI 53703',
  status:'delivered',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',updated_at:new Date().toISOString()};
const pdf=await PDFDocument.create();
for(let i=1;i<=3;i++)pdf.addPage().drawText('Delivery receipt   /   Fixture page '+i,{x:48,y:730,size:19});
const pdfBytes=Buffer.from(await pdf.save());

async function scenario(browser,width,nativeShare){
  const office=await visit(browser,{width,height:width===320?680:844},{profile:'carrier'});
  const {page}=office;
  const png=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=540;c.height=720;
    const ctx=c.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle='#173058';ctx.font='bold 24px sans-serif';ctx.fillText('Delivery receipt   /   Fixture 02',32,60);
    return c.toDataURL('image/png').split(',')[1];
  }),'base64');

  page.setDefaultTimeout(6500);
  const blobById=new Map([[id(501),pdfBytes],[id(502),png],[id(503),pdfBytes],[id(504),png],[id(505),pdfBytes]]);
  const docs=['POD-Delivery-1.pdf','POD-Delivery-2.png','POD-Delivery-3.pdf','POD-Delivery-3.pdf','ratecon.pdf'].map((file_name,i)=>{
    const key=id(501+i),bytes=blobById.get(key);
    return {id:key,load_id:load.id,kind:i===4?'ratecon':'pod',file_name,mime_type:bytes===png?'image/png':'application/pdf',is_current:true,is_ready:true,operator_visible:true,
      storage_backend:'database',chunk_count:1,byte_size:bytes.length,sha256:sha(bytes)};
  });
  const draft={load_id:load.id,load_number:load.load_number,draft_id:'D-7314',broker_name:load.broker_name,driver_name:'Fixture driver',
    status:'pending_review',deliveries:{total:3,covered:[],assignments:[]},notifications:docs.slice(0,4).map((d,i)=>({
      document_id:d.id,file_name:d.file_name,status:'accepted',review_status:'PENDING',sha256:d.sha256,received_at:new Date(Date.now()-3600000*(i+1)).toISOString(),
    }))};
  const writes=[];
  const reads=[],saved=[];
  page.on('download',download=>saved.push(download.suggestedFilename()));
  await page.evaluate(enabled=>{
    Object.defineProperty(navigator,'canShare',{value:enabled?({files})=>files?.length===1:undefined});
    Object.defineProperty(navigator,'share',{value:enabled?async({files})=>{
      const [f]=files;
      window.lastShared={name:f.name,type:f.type,bytes:Array.from(new Uint8Array(await f.arrayBuffer()))};
      throw new DOMException('Cancelled by user','AbortError');
    }:undefined});
  },nativeShare);
  await page.route('**/rest/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
    if(req.method()==='OPTIONS')return route.fallback();
    const reply=json=>route.fulfill({json});
    if(name==='rr_lease_loads'){
      assert.ok(url.searchParams.get('operator_id')?.includes(load.operator_id));
      const filter=url.searchParams.get('status');
      if(filter&&!filter.includes(load.status))return reply([]);
      return route.fulfill({json:url.searchParams.has('id')?load:[load],headers:{'content-range':'0-0/1'}});
    }
    if(name==='rr_lease_documents'){
      assert.ok(url.searchParams.get('load_id')?.includes(load.id));
      return reply(docs);
    }

    if(name==='rr_lease_driver_route')return reply([{...office.stops[0],doneAt:load.updated_at},...[1,2,3].map(n=>({...office.stops[1],kind:'delivery',key:'delivery-'+n,number:n,place:'Drop '+n,doneAt:load.updated_at,
      pods:docs.slice(n-1,n===3?4:n).map(d=>({id:d.id,name:d.file_name,original:true}))}))]);
    if(name==='rr_company_billing_status')return reply([{load_id:load.id,status:'none',revision:0,invoice_number:null,invoiced_at:null,paid_at:null,source:'none',can_edit:true}]);
    if(name==='rr_company_confirm_rate'){
      const data=req.postDataJSON(); writes.push([name,data]);draft.gross_cents=load.gross_cents;
      return reply(true);
    }
    if(name==='rr_company_confirm_pod'){
      const data=req.postDataJSON();writes.push([name,data]);
      const doc=draft.notifications.find(el=>el.document_id===data.p_document_id);doc.review_status='APPROVED';doc.verified_for_billing=true;
      draft.deliveries.covered.push({delivery:data.p_delivery,document_id:data.p_document_id});draft.deliveries.assignments=draft.deliveries.covered;return reply(true);
    }
    if(name==='rr_lease_pod_invoice_drafts')return reply([draft]);
    if(name==='rr_company_invoice_request_status')return reply('eligible');
    if(name==='rr_lease_download_chunk'||name==='rr_lease_pod_workflow_original'){
      const args=req.postDataJSON(),doc=docs.find(d=>d.id===args.p_document_id);
      assert.ok(doc);
      assert.deepEqual(args,{p_document_id:doc.id,p_index:0});
      assert.match(req.headers().authorization||'',/^Bearer /);
      reads.push(doc.id);
      const base64=blobById.get(doc.id).toString('base64');
      return reply(name==='rr_lease_download_chunk'?base64:{...doc,base64});
    }
    return route.fallback();
  });
  const button=name=>page.getByRole('button',{name,exact:true});

  async function inspect(b){
    await b.tap();
    const dialog=page.getByRole('dialog');await dialog.getByRole('link',{name:'Download',exact:true}).waitFor();
    await dialog.getByRole('button',{name:'Close'}).tap();await dialog.waitFor({state:'hidden'});
  }
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await button('Company control').tap();
    await page.getByTestId('today-driver').filter({hasText:'Fixture driver'}).tap();
    await page.getByRole('button',{name:/Load #7314/}).tap();
    await page.getByText('Load documents',{exact:true}).waitFor();
    assert.deepEqual(reads,[],'Opening a trip must not fetch any original.');

    await button(/^Generate invoice$/).tap();
    await button('Approve rate con · $3,900.00').waitFor();await page.getByText('0 of 3 verified',{exact:true}).waitFor();
    assert.equal(await button(/^Open POD file /).count(),4);
    assert.equal(await button(/^Open POD file . for delivery 3$/).count(),2);
    assert.equal(await button(/^Approve (final )?POD/).count(),0);
    assert.equal(await button('Review delivery 1').count(),0,'Verify the rate before offering the next proof.');
    await inspect(button('View'));
    assert.deepEqual(writes,[],'Viewing a saved PDF must not approve it.');
    await page.getByText('$3,900.00 · 3 deliveries',{exact:true}).waitFor();
    await button('Approve rate con · $3,900.00').tap();
    await page.getByText('Rate verified',{exact:true}).waitFor();
    assert.deepEqual(writes,[['rr_company_confirm_rate',{p_load_id:load.id,p_document_id:id(505),p_sha256:docs[4].sha256,p_gross_cents:390000,p_total:3}]]);
    await inspect(button('Review delivery 1'));
    assert.equal(writes.length,1,'Opening and closing a proof must not approve it.');
    await button('Approve POD 1').waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Open POD file 1 for delivery 1');
    assert.ok(await button('Approve POD 1').evaluate(b=>b.getBoundingClientRect().bottom<innerHeight-75),
      'Show the approval above the mobile navigation after closing the preview.');
    await button('Approve POD 1').tap();
    await page.getByText('1 of 3 verified',{exact:true}).waitFor();
    await button('Review delivery 2').waitFor();
    assert.deepEqual(writes[1],['rr_company_confirm_pod',{p_load_id:load.id,p_document_id:id(501),p_sha256:docs[0].sha256,p_delivery:1,p_total:3,p_previous_document_id:null}]);
    await inspect(button('Open POD file 2 for delivery 3'));
    await button('Approve final POD').waitFor();
    await button('Reject').tap();
    assert.ok(await button('Reject POD').isDisabled());
    await page.getByLabel(/Why is this file unsuitable/).selectOption('Receipt only');
    assert.ok(await button('Reject POD').isEnabled());await button('Cancel').tap();
    assert.equal(writes.length,2);
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow '+client+' '+scroll);
    office.check();
    console.log('PASS 3 drops with 4 files, duplicate labels, verified rate and exact approval payload, reason-gated rejection and cancel without save, no overflow at '+width);
  }catch(e){
    console.error(await page.locator('body').innerText(),{reads,saved,width});throw e;
  }finally{await office.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await scenario(browser,390,false);
  await scenario(browser,320,true);
}finally{await browser.close();}
