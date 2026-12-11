// Local synthetic mobile test. visit() intercepts external calls; every account,
// stop, PDF, download and share below is a fixture. No production data or writes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const launchArgs=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
assert.ok(Array.isArray(launchArgs)&&launchArgs.every(arg=>typeof arg==='string'));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:launchArgs});
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const loadId=id(13),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sources=new Map(),documents=[],dimensions=[];
for(let index=0;index<=5;index++){
  const pdf=await PDFDocument.create({updateMetadata:false});
  const count=index?2:3,kind=index?'pod':'bol',name=index?'Delivery-'+index+'-signed-POD.pdf':'Pickup-original-BOL.pdf';
  for(let page=0;page<count;page++){
    const size=[500+index*10+page,700+index*10+page];
    pdf.addPage(size).drawText('Fixture '+kind.toUpperCase()+' '+index+' / page '+(page+1),{x:30,y:600,size:16});
    if(index)dimensions.push(size);
  }
  const bytes=Buffer.from(await pdf.save()),documentId=id(500+index);
  sources.set(documentId,bytes);
  documents.push({id:documentId,load_id:loadId,kind,file_name:name,mime_type:'application/pdf',
    storage_backend:'database',byte_size:bytes.length,sha256:sha(bytes),chunk_count:1,is_ready:true,is_current:true,operator_visible:true});
}
const now=new Date().toISOString();
const stops=documents.map((doc,index)=>({
  key:index?'completed-delivery-'+index:'completed-pickup',kind:index?'delivery':'pickup',number:index||1,
  place:index?'Fixture receiving '+index:'Completed shipper',
  address:index?(200+index)+' Main St, Austin, TX 78701':'101 Main St, Dallas, TX 75201',
  zone:'America/Chicago',arrivedAt:now,doneAt:now,arrivalEnabled:true,arrivalTimeEnabled:true,
  terminalProgress:{checkedInAt:now,handledAt:now,brokerOkAt:now},
  bolFiles:index?[]:[{id:doc.id,name:doc.file_name,original:true,attachedAt:now}],
  pods:index?[{id:doc.id,name:doc.file_name,original:true,attachedAt:now}]:[],
}));
const reads=[],queries=[],downloads=[];
let fixture,corruptId=null,blockedId=null,started,release,blocked;
function hold(documentId){
  blockedId=documentId;
  let timer;
  const beginning=new Promise((resolve,reject)=>{
    started=resolve;
    timer=setTimeout(()=>reject(Error('Timed out waiting for the authorized original read.')),8000);
  });
  blocked=new Promise(resolve=>{release=resolve;});
  return beginning.finally(()=>clearTimeout(timer));
}
function unblock(){blockedId=null;release?.();}
try{
  fixture=await visit(browser,{width:375,height:812},{profile:'driver',
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop();
      const reply=async data=>{await route.fulfill({json:data});return true;};
      if(name==='rr_lease_driver_route'&&req.postDataJSON().p_load_id===loadId)return reply(stops);
      if(['rr_pickup_attachments','rr_pickup_mail_status'].includes(name)&&req.postDataJSON().p_load_id===loadId){
        assert.equal(req.method(),'POST');
        assert.deepEqual(req.postDataJSON(),{p_load_id:loadId,p_stop_key:stops[0].key});
        const token=req.headers().authorization?.split(' ')[1];
        assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub,id(1));
        // The completed BOL loader rechecks its effective filing and exact stop.
        return reply(name==='rr_pickup_attachments'?[{...documents[0],attachment_kind:'bol'}]
          :{status:'ready',recipient:'assigned@example.test',cc:'driver@example.test',documentIds:[documents[0].id],sentParts:0});
      }
      if(name==='rr-arrival-pod-mail'&&req.postDataJSON().loadId===loadId){
        const body=req.postDataJSON(),stop=stops.find(stop=>stop.kind==='delivery'&&stop.key===body.stopKey);
        assert.ok(stop);
        assert.equal(req.method(),'POST');
        const token=req.headers().authorization?.split(' ')[1];
        assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub,id(1));
        assert.deepEqual(body,{loadId,stopKey:stop.key,recipient:'assigned@example.test',documentIds:stop.pods.map(doc=>doc.id),purpose:'delivery_review',statusOnly:true},
          'Opening completed documents may check mail status but must never submit email.');
        return reply({status:'ready',recipient:body.recipient});
      }
      if(name==='rr_lease_documents'&&url.searchParams.get('load_id')==='eq.'+loadId){
        assert.equal(req.method(),'GET');
        assert.equal(url.searchParams.get('is_ready'),'eq.true');
        // This is the driver's own session. Database RLS restricts its files;
        // the extra visibility filters are for a carrier previewing a driver.
        // The focused loader tests cover that separate preview branch.
        assert.ok([null,'eq.true'].includes(url.searchParams.get('operator_visible')));
        assert.ok([null,'neq.staging'].includes(url.searchParams.get('rr_lease_loads.status')));
        assert.match(req.headers().authorization||'',/^Bearer /);
        const token=req.headers().authorization.split(' ')[1];
        assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub,id(1));
        queries.push(url.searchParams.toString());
        let rows=documents;
        if(url.searchParams.has('id')){
          const filter=url.searchParams.get('id');
          if(filter.startsWith('eq.')){
            rows=rows.filter(doc=>filter==='eq.'+doc.id);
            assert.equal(rows.length,1);
            assert.equal(url.searchParams.get('kind'),'eq.'+rows[0].kind);
          }else{
            // The existing delivery review also rechecks shared POD metadata
            // with an in-list, before an individual original is downloaded.
            const matched=/^in\.\(([a-f\d,-]+)\)$/i.exec(filter);
            assert.ok(matched,'Only exact document IDs are valid in this fixture.');
            const requested=matched[1].split(',');
            assert.equal(new Set(requested).size,requested.length);
            rows=rows.filter(doc=>requested.includes(doc.id));
            assert.deepEqual(rows.map(doc=>doc.id).sort(),[...requested].sort());
            assert.equal(url.searchParams.get('kind'),'eq.pod');
            assert.ok(rows.every(doc=>doc.kind==='pod'));
            assert.equal(url.searchParams.get('operator_visible'),'eq.true');
            assert.equal(url.searchParams.get('rr_lease_loads.status'),'neq.staging');
          }
        }
        rows=rows.map(doc=>doc.id===corruptId?{...doc,sha256:'0'.repeat(64)}:doc);
        return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]||null:rows);
      }
      if(name==='rr_lease_download_chunk'){
        const args=req.postDataJSON();
        if(!sources.has(args.p_document_id))return false;
        assert.equal(args.p_index,0);
        assert.match(req.headers().authorization||'',/^Bearer /);
        reads.push(args.p_document_id);
        if(args.p_document_id===blockedId){started?.();await blocked;}
        return reply(sources.get(args.p_document_id).toString('base64'));
      }
      return false;
    },
  });
  const {page,context,check}=fixture;
  page.on('download',download=>downloads.push(download));
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files?.length===1});
    Object.defineProperty(navigator,'share',{configurable:true,value:async({files})=>{
      const file=files[0];
      window.completedShared={name:file.name,type:file.type,bytes:Array.from(new Uint8Array(await file.arrayBuffer()))};
      throw new DOMException('Fixture user cancelled share','AbortError');
    }});
  });
  const row=page.locator('details[data-compact] > summary').filter({hasText:'Dallas, TX → Austin, TX'});
  await row.tap();
  const history=row.locator('..').getByRole('region',{name:'Completed load details'});
  const bol=history.getByRole('button',{name:'Download BOL',exact:true});
  const pods=history.getByRole('button',{name:'Download POD',exact:true});
  const all=history.getByRole('button',{name:'Download All PODs (5)',exact:true});
  await all.waitFor();
  const packetArea=history.locator('div[class*="allDownloads"]');
  assert.equal(await bol.count(),1);assert.equal(await pods.count(),5);
  assert.equal(await history.getByRole('button',{name:/^View POD/}).count(),5);
  assert.equal(await history.getByRole('button',{name:/^View BOL/}).count(),1);
  assert.ok(await all.isEnabled());
  async function sameOriginal(download,doc){
    assert.equal(download.suggestedFilename(),doc.file_name);
    assert.equal(await download.failure(),null);
    assert.equal(sha(await readFile(await download.path())),doc.sha256);
  }
  function ready(control){return control.waitFor({state:'visible'}).then(async()=>{
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(button=>button.textContent===label&&!button.disabled),
      control===all?'Download All PODs (5)':'Download BOL');
  });}

  // A rapid double click still retrieves and downloads the original only once.
  let beginning=hold(documents[0].id);
  let waiting=page.waitForEvent('download');
  await bol.evaluate(button=>{button.click();button.click();});
  await beginning;
  assert.deepEqual(reads,[documents[0].id]);
  unblock();
  await sameOriginal(await waiting,documents[0]);
  await ready(bol);
  assert.equal(downloads.length,1);

  const share=bol.locator('..').getByRole('button',{name:'Save or share',exact:true});
  await share.tap();
  await page.waitForFunction(()=>window.completedShared);
  const shared=await page.evaluate(()=>window.completedShared);
  assert.equal(shared.name,documents[0].file_name);
  assert.equal(shared.type,'application/pdf');
  assert.equal(sha(Buffer.from(shared.bytes)),documents[0].sha256);
  assert.equal(reads.length,1,'Sharing reuses the verified original already prepared.');
  assert.equal(await bol.locator('..').getByRole('alert').count(),0,'Cancelling native sharing is not a failed download.');

  waiting=page.waitForEvent('download');
  await pods.nth(3).tap();
  await sameOriginal(await waiting,documents[4]);
  assert.equal(downloads.length,2);

  // Cancel while a source is pending; no late packet or later source read is allowed.
  const beforeCancel=reads.length;
  beginning=hold(documents[1].id);
  await all.tap();await beginning;
  await packetArea.getByRole('button',{name:'Cancel',exact:true}).tap();
  unblock();await ready(all);
  assert.deepEqual(reads.slice(beforeCancel),[documents[1].id]);
  assert.equal(downloads.length,2);

  // A damaged middle POD rejects the whole packet instead of emitting the first pages.
  corruptId=documents[3].id;
  await all.tap();
  await packetArea.getByRole('alert').filter({hasText:/Could not download Delivery 3/}).waitFor();
  await ready(all);
  assert.equal(downloads.length,2);
  corruptId=null;

  const beforePacket=reads.length;
  waiting=page.waitForEvent('download');
  await all.tap();
  const packet=await waiting;
  assert.match(packet.suggestedFilename(),/^Load-.*-All-PODs\.pdf$/);
  assert.equal(await packet.failure(),null);
  const packetBytes=await readFile(await packet.path());
  const pdf=await PDFDocument.load(packetBytes);
  assert.equal(pdf.getPageCount(),10);
  assert.deepEqual(pdf.getPages().map(page=>[page.getWidth(),page.getHeight()]),dimensions);
  assert.deepEqual(reads.slice(beforePacket),documents.slice(1).map(doc=>doc.id));
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({data:Uint8Array.from(packetBytes),isEvalSupported:false,useSystemFonts:true});
  try{
    const rendered=await task.promise;
    const attachments=Object.values(await rendered.getAttachments());
    assert.equal(attachments.length,5);
    for(const [index,doc] of documents.slice(1).entries()){
      const attachment=attachments.find(item=>item.filename===String(index+1).padStart(2,'0')+'-'+doc.file_name);
      assert.ok(attachment);assert.equal(sha(attachment.content),doc.sha256);
    }
  }finally{await task.destroy();}
  await packetArea.getByRole('status').filter({hasText:'5 PODs · 10 pages'}).waitFor();
  assert.equal(await history.getByRole('button',{name:'Download POD',exact:true}).count(),5);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'No horizontal overflow at iPhone width.');
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
  assert.equal(fixture.arrivals(),0);assert.deepEqual(fixture.completions,[]);
  assert.ok(queries.length>6);
  const output=process.env.COMPLETED_DOWNLOAD_SCREENSHOTS||process.env.COMPANY_SCREENSHOTS;
  if(output){await mkdir(output,{recursive:true});await history.screenshot({path:join(output,'completed-pod-downloads-phone.png')});}
  check();
  console.log('PASS — mobile BOL/POD originals, five-POD packet, source integrity, order, sharing, duplicate click, cancel and corruption checks.');
  await context.close();
}catch(error){
  if(fixture?.page)console.error((await fixture.page.locator('body').innerText()).slice(0,7000));
  throw error;
}finally{unblock();await browser.close();}
