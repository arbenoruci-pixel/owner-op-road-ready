// Only a local production build. visit() seeds a fixture user and intercepts external traffic.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const output=process.env.COMPANY_SCREENSHOTS;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const load={id:id(300),operator_id:id(2),load_number:'7314',broker_name:'Lakeview Freight',steps:[],broker_rules:{},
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
  const blobById=new Map([[id(501),pdfBytes],[id(502),png],[id(503),png]]);
  const docs=[['Signed POD - three pages.pdf','application/pdf'],['Receiving copy.png','image/png'],['Damaged.png','image/png']].map(([file_name,mime_type],i)=>{
    const key=id(501+i),bytes=blobById.get(key);
    return {id:key,load_id:load.id,kind:'pod',file_name,mime_type,is_current:true,is_ready:true,operator_visible:true,
      storage_backend:'database',chunk_count:1,byte_size:bytes.length,sha256:i===2?'0'.repeat(64):sha(bytes)};
  });
  const draft={load_id:load.id,load_number:load.load_number,draft_id:'D-7314',broker_name:load.broker_name,driver_name:'Fixture driver',
    status:'pending_review',deliveries:{total:1,covered:[]},notifications:docs.slice(0,2).map(d=>({
      document_id:d.id,file_name:d.file_name,status:'accepted',review_status:'PENDING',
    }))};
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
    if(name==='rr_lease_driver_route')return reply([office.stops[0],{...office.stops[1],doneAt:load.updated_at,
      pods:docs.slice(0,2).map(d=>({id:d.id,name:d.file_name,original:true}))}]);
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
  async function save(control,doc){
    const [download]=await Promise.all([page.waitForEvent('download'),control.tap()]);
    assert.equal(download.suggestedFilename(),doc.file_name);
    assert.equal(await download.failure(),null);
    assert.deepEqual(await readFile(await download.path()),blobById.get(doc.id));
  }
  async function viewer(opener,doc,label){
    const offset=reads.length;
    await opener.tap();
    const dialog=page.getByRole('dialog');
    const download=dialog.getByRole('link',{name:'Download',exact:true});
    await download.waitFor();
    if(doc.mime_type==='application/pdf'){
      await dialog.getByRole('img',{name:'Page 3 of 3'}).waitFor();
      await dialog.getByRole('button',{name:/Zoom 2/}).tap();
      await dialog.getByRole('button',{name:'Fit width'}).tap();
    }else await dialog.locator('img').waitFor();
    assert.equal(await download.getAttribute('download'),doc.file_name);
    assert.match(await download.getAttribute('href'),/^blob:/);
    const rect=await download.boundingBox();
    assert.ok(rect.x>=0&&rect.x+rect.width<=width+1&&rect.y>=0&&rect.y+rect.height<=page.viewportSize().height+1,'Visible without scrolling');
    const share=dialog.getByRole('button',{name:'Share',exact:true});
    if(nativeShare){
      await page.evaluate(()=>{window.lastShared=null;});
      await share.tap();
      await page.waitForFunction(()=>window.lastShared);
      const file=await page.evaluate(()=>window.lastShared);
      assert.deepEqual([file.name,file.type],[doc.file_name,doc.mime_type]);
      assert.deepEqual(Buffer.from(file.bytes),blobById.get(doc.id));
    }else assert.equal(await share.count(),0);
    if(output){
      await mkdir(output,{recursive:true});
      await page.screenshot({path:join(output,'download-'+width+'-'+label+'.png')});
    }
    await save(download,doc);
    assert.deepEqual(reads.slice(offset),[doc.id],'Sharing or saving an open file must reuse the verified bytes.');
    await dialog.getByRole('button',{name:'Close'}).tap();
    await dialog.waitFor({state:'hidden'});
  }
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await button('Company control').tap();
    await page.getByTestId('today-driver').filter({hasText:'Fixture driver'}).tap();
    await page.getByRole('button',{name:/Load #7314/}).tap();
    await page.getByText('Load documents',{exact:true}).waitFor();
    assert.deepEqual(reads,[],'Opening a trip must not fetch any original.');
    await viewer(button('POD '+docs[0].file_name),docs[0],'pdf');
    await viewer(button('Open POD · '+docs[1].file_name),docs[1],'image');
    await save(button('Download '+docs[0].file_name),docs[0]);
    await button('Download '+docs[2].file_name).tap();
    await page.getByRole('alert').filter({hasText:/differs from the original/}).waitFor();
    assert.deepEqual(saved,[docs[0].file_name,docs[1].file_name,docs[0].file_name],'Corrupt data must never download.');
    await button('Review invoice draft').tap();
    const originals=button('View POD original');
    await viewer(originals.first(),docs[0],'draft-pdf');
    await viewer(originals.last(),docs[1],'draft-image');
    office.check();
    console.log('Passed verified PDF and image downloads in My Drivers and invoice review',width+'px',nativeShare?'with native sharing':'without native sharing');
  }catch(e){
    console.error(await page.locator('body').innerText(),{reads,saved,width});throw e;
  }finally{await office.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await scenario(browser,390,false);
  await scenario(browser,320,true);
}finally{await browser.close();}
