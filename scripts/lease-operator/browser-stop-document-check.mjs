// Synthetic local browser proof. No real reader call, email or stop change.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {SMART_READING_VERSION} from '../../lib/reader-ai/smartReading.js';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
for(const [index,number] of ['FIX-100','OTHER-999'].entries()){
  const page=pdf.addPage([612,792]);
  page.drawText('BILL OF LADING - PAGE '+(index+1),{x:55,y:730,size:22,font});
  page.drawText('LOAD NUMBER: '+number,{x:55,y:680,size:18,font});
  page.drawText('BOL NUMBER: B-888',{x:55,y:640,size:18,font});
}
const bytes=Buffer.from(await pdf.save()),doc={id:'00000000-0000-4000-8000-000000000106',
  load_id:'00000000-0000-4000-8000-000000000003',file_name:'review-two-pages.pdf',kind:'bol',attachment_kind:'bol',
  mime_type:'application/pdf',is_ready:true,chunk_count:1,storage_backend:'database',byte_size:bytes.length,
  sha256:createHash('sha256').update(bytes).digest('hex'),created_at:new Date().toISOString()};
const reads=[];let configs=0,release;
const held=new Promise(resolve=>{release=resolve;});
let fixture;
try{
  fixture=await visit(browser,{width:390,height:844},{pickupTools:true,
    configureStops(stops){Object.assign(stops[0],{arrivedAt:new Date().toISOString(),terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:new Date().toISOString(),handledAt:new Date().toISOString()},
      bolFiles:[{id:doc.id,name:doc.file_name,original:true,attachedAt:doc.created_at}]});},
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_pickup_attachments'){await route.fulfill({json:[doc]});return true;}
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[]});return true;}
      if(name==='rr_lease_download_chunk'){
        assert.deepEqual(req.postDataJSON(),{p_document_id:doc.id,p_index:0});
        await route.fulfill({json:bytes.toString('base64')});return true;
      }
      if(name==='rr_driver_terminal_step'||name==='rr-pickup-packet')throw Error('Document check must not send email or complete a stop.');
      if(url.pathname!=='/api/reader/classify')return false;
      if(req.method()==='GET'){
        configs++;await route.fulfill({json:{enabled:true,model:'fixture-model',smartReading:{enabled:true,version:SMART_READING_VERSION}}});return true;
      }
      assert.equal(req.method(),'POST');const body=req.postDataJSON();reads.push(body);
      assert.ok(req.headers().authorization?.startsWith('Bearer '));assert.equal(body.operation,'read');assert.equal(body.pageNumber,2);
      assert.match(body.text,/LOAD NUMBER: OTHER-999/);assert.doesNotMatch(body.text,/FIX-100/);
      const image=Buffer.from(body.image.split(',')[1],'base64');assert.ok(image.length<2_000_000);
      if(reads.length===1){
        await held;
        await route.fulfill({json:{ok:true,pageNumber:2,result:{version:SMART_READING_VERSION,kind:'bol',quality:'partial',delivery:'pickup_only',
          origin:'machine',passes:2,method:'two_independent_image_reads',model:'fixture-model',imageHash:createHash('sha256').update(image).digest('hex'),
          fields:[{field:'bolNumber',rawValue:'B-888',quotes:['BOL NUMBER: B-888','BOL NUMBER: B-888'],locations:['upper','upper']}],issues:['page_not_fully_readable']}}});
      }else{
        assert.equal(reads.length,2,'No automatic reader retry is permitted.');
        await route.fulfill({status:429,headers:{'Retry-After':'30'},json:{ok:false,diagnostic:{retryAfterMs:5000}}});
      }
      return true;
    },
  });
  const {page}=fixture;
  await page.emulateMedia({colorScheme:'light'});
  await button(page,'Review pickup').tap();
  const panel=page.locator('[data-pickup-wizard="3"]');await panel.waitFor();
  const check=panel.locator('details').filter({has:page.locator('summary').filter({hasText:'Smart document check'})});
  await check.locator('summary').tap();assert.equal(reads.length,0);assert.equal(configs,0);
  await button(check,'Open page for checking').tap();
  await check.getByText('review-two-pages.pdf · Page 1 of 2',{exact:true}).waitFor({timeout:30000});
  assert.equal(reads.length,0,'Previewing a saved original must not trigger an AI read.');
  await check.getByRole('spinbutton').fill('2');assert.equal(await button(check,'Check this page').isEnabled(),false);
  await button(check,'View selected page').tap();
  await check.getByText('review-two-pages.pdf · Page 2 of 2',{exact:true}).waitFor();
  assert.ok(await check.locator('img').evaluate(image=>image.naturalWidth<=1800&&image.naturalHeight<=1800));
  const colors=await check.evaluate(element=>{
    const background=getComputedStyle(element).backgroundColor;
    return ['summary','p','select','input','button'].map(selector=>{
      const style=getComputedStyle(element.querySelector(selector));
      return {selector,foreground:style.color,background:style.backgroundColor==='rgba(0, 0, 0, 0)'?background:style.backgroundColor};
    });
  });
  const luminance=color=>color.match(/[\d.]+/g).slice(0,3).map(Number).map(value=>value/255)
    .map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
    .reduce((total,value,index)=>total+value*[.2126,.7152,.0722][index],0);
  const contrast=colors.map(row=>{
    const foreground=luminance(row.foreground),background=luminance(row.background);
    const ratio=(Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05);
    assert.ok(ratio>=4.5,row.selector+' must remain legible with a light OS preference.');
    return {...row,ratio:Number(ratio.toFixed(2))};
  });
  if(process.env.STOP_CHECK_SCREENSHOTS){
    await mkdir(process.env.STOP_CHECK_SCREENSHOTS,{recursive:true});
    await check.evaluate(element=>element.scrollIntoView({block:'start'}));
    await page.screenshot({path:join(process.env.STOP_CHECK_SCREENSHOTS,'smart-check-expanded-light-390.png')});
    await check.screenshot({path:join(process.env.STOP_CHECK_SCREENSHOTS,'smart-check-preview-light.png')});
  }
  console.log('Light-preference contrast:',JSON.stringify(contrast));
  const readStarted=page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/api/reader/classify'));
  await button(check,'Check this page').tap();
  await check.getByRole('status').filter({hasText:'Checking this page'}).waitFor();
  assert.equal(await button(panel,'Continue to finish').isEnabled(),false,'Review cannot advance while a check is unresolved.');
  await readStarted;
  release();
  await check.getByRole('region',{name:'Document check result'}).waitFor();
  assert.match(await check.innerText(),/Printed load number needs review: OTHER-999; assigned load: FIX-100/);
  assert.match(await check.innerText(),/Page 2 · Advisory result/);assert.equal(reads.length,1);
  assert.equal(await button(panel,'Continue to finish').isEnabled(),true,'Advisory findings do not change manual stop readiness.');
  await button(check,'Check this page').tap();
  await button(check,/Try again in/).waitFor();
  assert.equal(await button(check,/Try again in/).isEnabled(),false);assert.equal(reads.length,2);assert.equal(configs,2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  assert.deepEqual(fixture.completions,[]);assert.deepEqual(fixture.reviewRequests,[]);fixture.check();
  console.log('Passed explicit saved PDF page check, exact preview/page binding, advisory findings, finish busy guard and Retry-After cooldown.');
}finally{release();await fixture?.context.close();await browser.close();}
