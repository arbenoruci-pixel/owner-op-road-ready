// The local visit intercepts all external traffic. Only these synthetic bytes reach the upload RPC mock.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument,rgb} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const shots=process.env.COMPANY_SCREENSHOTS;
const load={id:id(300),operator_id:id(2),load_number:'7314',broker_name:'Lakeview Freight',steps:[],broker_rules:{},
  pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Madison, WI 53703',
  status:'delivered',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',updated_at:new Date().toISOString()};
const pdf=await PDFDocument.create();
for(let i=1;i<=3;i++){
  const p=pdf.addPage([350,480]);
  p.drawRectangle({x:0,y:0,width:350,height:480,color:i===2?rgb(.72,.74,.79):rgb(1,1,1)});
  // A photographed form with a darker border, entirely synthetic.
  if(i===2){
    p.drawRectangle({x:0,y:0,width:350,height:480,color:rgb(.12,.14,.17)});
    p.drawRectangle({x:20,y:26,width:310,height:428,color:rgb(.88,.9,.94)});
  }
  p.drawText('Receiving copy   /   Page '+i,{x:24,y:437,size:18});
  p.drawText('Delivery received',{x:24,y:270,size:12});
  p.drawLine({start:{x:24,y:80},end:{x:300,y:80}});
  p.drawText('Signature',{x:24,y:60,size:12});
}
const bytes=Buffer.from(await pdf.save());
const doc={id:id(501),load_id:load.id,kind:'pod',file_name:'Delivery.pdf',mime_type:'application/pdf',
  is_current:true,is_ready:true,operator_visible:true,storage_backend:'database',chunk_count:1,byte_size:bytes.length,sha256:sha(bytes)};
let revision=0,copy=null;
const parts=[];
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const office=await visit(browser,{width:375,height:812},{profile:'carrier'});
  const {page}=office;
  page.setDefaultTimeout(16000);
  await page.route('**/rest/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
    if(req.method()==='OPTIONS')return route.fallback();
    const reply=json=>route.fulfill({json});
    if(name==='rr_lease_loads'){
      const filter=url.searchParams.get('status');
      if(filter&&!filter.includes(load.status))return reply([]);
      return route.fulfill({json:url.searchParams.has('id')?load:[load],headers:{'content-range':'0-0/1'}});
    }
    if(name==='rr_lease_documents')return reply([doc]);
    if(name==='rr_lease_driver_route')return reply([office.stops[0],{...office.stops[1],doneAt:load.updated_at,
      pods:[{id:doc.id,name:doc.file_name,original:true}]}]);
    if(name==='rr_company_invoice_request_status')return reply('eligible');
    if(name==='rr_lease_download_chunk')return reply(bytes.toString('base64'));
    if(name==='rr_company_scan_read'||name==='rr_company_scan_write'){
      const args=req.postDataJSON();
      assert.equal(args.p_document_id,doc.id);
      if(args.p_revision!==undefined)assert.equal(args.p_revision,revision);
      if(name==='rr_company_scan_read'){
        if(args.p_index!==undefined)return reply({body:parts[args.p_index].toString('base64')});
        return reply(copy?{revision,corrected:true,bytes:copy.length,sha256:sha(copy)}:{revision,corrected:false});
      }
      if(args.p_restore){
        assert.ok(copy);copy=null;parts.length=0;
      }else{
        assert.equal(args.p_index,parts.length);
        parts.push(Buffer.from(args.p_body,'base64'));
        const result=Buffer.concat(parts);
        if(result.length<args.p_bytes)return reply(0);
        assert.equal(sha(result),args.p_sha256);
        copy=result;
      }
      return reply(++revision);
    }
    return route.fallback();
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const tap=name=>button(name).tap();
  async function screenshot(name){
    if(!shots)return;
    await mkdir(shots,{recursive:true});
    await page.screenshot({path:join(shots,'scan-'+name+'.png')});
  }
  try{
    await page.getByLabel('Profile',{exact:true}).tap();
    await tap('Company control');
    await page.getByTestId('today-driver').filter({hasText:'Fixture driver'}).tap();
    await page.getByRole('button',{name:/Load #7314/}).tap();
    await tap('POD Delivery.pdf');
    await page.getByRole('img',{name:'Page 3 of 3'}).waitFor();
    const middle=page.getByRole('img',{name:'Page 2 of 3'});
    await middle.evaluate(canvas=>canvas.scrollIntoView({block:'center',behavior:'instant'}));
    await button('AI Scan').getByText('Page 2',{exact:true}).waitFor();
    await screenshot('current-page');
    await tap('AI Scan');
    await page.getByRole('img',{name:'Page 2 before edit'}).waitFor();
    assert.equal(await button('Select page 2').getAttribute('aria-pressed'),'true');
    for(let i=1;i<=3;i++)await button('Select page '+i).locator('img').waitFor();
    await screenshot('pages');
    await tap('AI edges');
    const outline=page.locator('[data-road-ready-scanner-review] polygon');
    await outline.waitFor();
    const width=await outline.evaluate(p=>p.getBBox().width);
    assert.ok(width>200);
    await screenshot('ai-edges');
    await tap('Full page');
    await page.waitForFunction(w=>document.querySelector('[data-road-ready-scanner-review] polygon').getBBox().width>w, width+10);
    await tap('Find edges with AI');
    await page.waitForFunction(w=>Math.abs(document.querySelector('[data-road-ready-scanner-review] polygon').getBBox().width-w)<2,width);
    const corner=button('Top left');
    const start=await corner.locator('circle').last().getAttribute('cx');
    await corner.press('ArrowRight');
    assert.notEqual(await corner.locator('circle').last().getAttribute('cx'),start);
    await tap('Use page');
    await page.getByRole('img',{name:'Page 2 after edit'}).waitFor();
    await tap('Enhance');
    await tap('Show before');
    assert.ok(await button('Upload & Replace').isDisabled());
    await tap('Show edited');
    await tap('Crop & rotate');
    await tap('Rotate');
    await tap('Use page');
    await page.getByRole('img',{name:'Page 2 after edit'}).waitFor();
    await tap('Select page 3');
    await tap('B&W');
    await tap('Undo page');
    await tap('Select page 2, edited');
    await page.getByRole('img',{name:'Page 2 after edit'}).waitFor();
    await screenshot('edited');
    assert.equal(revision,0);
    await tap('Upload & Replace');
    await page.getByText(/Corrected copy saved/).waitFor();
    await page.getByRole('img',{name:'Page 3 of 3'}).waitFor();
    assert.equal(revision,1);
    await button('AI Scan').getByText('Page 2',{exact:true}).waitFor();
    const replacement=await PDFDocument.load(copy);
    assert.equal(replacement.getPageCount(),3);
    assert.equal(replacement.getPage(0).getWidth(),350);
    assert.ok(Math.abs(replacement.getPage(1).getWidth()-480)<.001);
    assert.equal(replacement.getPage(2).getWidth(),350);
    await tap('Close');
    const [download]=await Promise.all([page.waitForEvent('download'),tap('Download Delivery.pdf')]);
    assert.deepEqual(await readFile(await download.path()),copy);
    await tap('Open POD · Delivery.pdf');
    await page.getByText(/Corrected copy ·/).waitFor();
    await tap('AI Scan');
    await tap('Original & restore');
    const [original]=await Promise.all([page.waitForEvent('download'),page.getByRole('link',{name:'Download original'}).tap()]);
    assert.deepEqual(await readFile(await original.path()),bytes);
    await tap('Confirm restore');
    await page.getByText('Original restored',{exact:true}).waitFor();
    assert.equal(revision,2);
    const [restored]=await Promise.all([page.waitForEvent('download'),page.getByRole('link',{name:'Download',exact:true}).tap()]);
    assert.deepEqual(await readFile(await restored.path()),bytes);
    office.check();
    console.log('Passed AI Scan on a three-page PDF, comparison, rotate, undo, upload, corrected download and restore');
  }catch(error){
    await screenshot('failed');
    console.error(await page.locator('body').innerText(),{revision});
    throw error;
  }finally{await office.context.close();}
}finally{await browser.close();}
