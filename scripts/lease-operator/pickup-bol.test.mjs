import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bolReviewDraft,captureBolMailGesture,prepareBolReview} from '../../app/operator/bolReviewEmail.js';
import {bolMime, filePickupBol, MAX_BOL_BYTES} from '../../app/operator/pickupBol.js';

test('pickup BOL validation supports mobile files with no MIME and rejects oversize or non-document originals', () => {
  assert.equal(bolMime(new File(['file'],'camera.JPG')), 'image/jpeg');
  assert.equal(bolMime(new File(['file'],'bol.pdf',{type:'application/pdf'})), 'application/pdf');
  assert.equal(MAX_BOL_BYTES,2900000);
  for (const file of [new File([],'empty.pdf'), new File(['text'],'file.txt'),
    new File([new Uint8Array(MAX_BOL_BYTES+1)],'large.png'),new File(['html'],'fake.pdf',{type:'text/html'})]) {
    assert.throws(() => bolMime(file),/Choose a PDF/);
  }
});

test('filing sends the exact selected bytes for the displayed pickup and does not send an email', async () => {
  const bytes = Buffer.from('%PDF-1.7 original BOL');
  const file = new File([bytes],'BOL.pdf');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const calls = [];
  const client = {rpc:async (name, body) => {
    calls.push({name,body});return {data:{id:'doc-a',kind:'bol',load_id:'load-a',sha256:hash}};
  }};
  assert.equal((await filePickupBol(client,'load-a','pickup-2',file,'request-a')).id,'doc-a');
  assert.deepEqual(calls,[{name:'rr_pickup_bol_file',body:{p_load_id:'load-a',p_stop_key:'pickup-2',p_request_id:'request-a',
    p_file_name:'BOL.pdf',p_mime:'application/pdf',p_base64:bytes.toString('base64'),p_sha256:hash}}]);
  const wrongLoad = {rpc:async () => ({data:{id:'doc-b',kind:'bol',load_id:'load-b',sha256:hash}})};
  await assert.rejects(filePickupBol(wrongLoad,'load-a','pickup-2',file,'request-a'), /Could not confirm/);
});

test('the saved BOL opens a driver draft with an expiring original link, the assigned broker and the Narta office copy', async () => {
  const id = '00112233-4455-4677-8899-aabbccddeeff';
  const origin = 'https://driver.example.test';
  const load = 'L-74';
  const stop = 'pickup-a';
  const expiresAt = new Date(Date.now() + 2*86400000).toISOString();
  const recipient = 'de.sk+night@example.test';
  const cc = 'nartaexpress@hotmail.com';
  const requestApi = async (client, path, args) => {
    assert.equal(path,'bol/review-link');
    assert.deepEqual(args,{loadId:load,stopKey:stop,documentId:'original'});
    return {url:'/bol-review#'+id,recipient,cc,expiresAt};
  };
  const result = await prepareBolReview({client:{},requestApi,origin,loadId:load,stopKey:stop,documentId:'original'});
  assert.equal(result.url,origin+'/bol-review#'+id);
  const draft = bolReviewDraft({...result,loadNumber:load,stopLabel:'Pickup 2',place:'Example warehouse'});
  const target = new URL(draft.href);
  assert.equal(decodeURIComponent(target.pathname),recipient);
  assert.equal(target.searchParams.get('cc'),cc);
  assert.match(target.searchParams.get('subject'),/L-74/);
  assert.match(target.searchParams.get('body'),/Pickup 2 · Example warehouse/);
  assert.ok(target.searchParams.get('body').includes(result.url));
  assert.match(target.searchParams.get('body'),/confirm everything is in order and I am cleared to depart/);
  assert.equal(target.searchParams.has('from'),false);
});

test('manual BOL attachment requires a verified broker and Narta, and retains the original when secure sharing fails', async () => {
  const origin = 'https://driver.example.test';
  const recipient = 'assigned@example.test';
  const cc = 'nartaexpress@hotmail.com';
  const args = {origin,loadId:'load',stopKey:'pickup',documentId:'doc'};
  const client = {rpc:async (name, params) => {
    assert.equal(name,'rr_driver_bol_mail_status');
    assert.deepEqual(params,{p_load_id:'load',p_stop_key:'pickup',p_document_id:'doc'});
    return {data:{status:'ready',recipient}};
  }};
  for (const url of ['https://another.example/bol-review#stolen','javascript:alert(1)','/bol-review#invalid']) {
    const result = await prepareBolReview({...args,client,requestApi:async () => ({recipient,cc,url,expiresAt:'2099-01-01'})});
    assert.deepEqual(result,{recipient,cc,attachmentOnly:true});
  }
  const fallback = await prepareBolReview({...args,client,requestApi:async () => {throw Error('offline');}});
  const draft = bolReviewDraft({...fallback,loadNumber:'123',stopLabel:'Pickup'});
  assert.doesNotMatch(new URL(draft.href).searchParams.get('body'),/https?:|attached/i);
  assert.equal(bolReviewDraft({...fallback,recipient:recipient+'\r\nBcc: injected@example.test'}),null);
  assert.equal(bolReviewDraft({...fallback,cc:'wrong@example.test'}),null);
  const blocked = await prepareBolReview({...args,client:{rpc:async () => ({data:{status:'unavailable',recipient}})},requestApi:async () => {throw Error();}});
  assert.ok(blocked.error);
  assert.equal(blocked.recipient,undefined);
});

test('only the original still-active save gesture can hand a new BOL to Mail once', () => {
  const browser = new EventTarget();
  browser.document = new EventTarget();
  browser.document.visibilityState = 'visible';
  const activation = {isActive:true};
  browser.navigator = {userActivation:activation};
  const immediate = captureBolMailGesture(browser);
  assert.equal(immediate.take(),true);
  assert.equal(immediate.take(),false);
  for (const event of ['pointerdown','keydown','visibilitychange','blur','pagehide']) {
    const gesture = captureBolMailGesture(browser);
    (['blur','pagehide'].includes(event) ? browser : browser.document).dispatchEvent(new Event(event));
    assert.equal(gesture.take(),false);
  }
  const delayed = captureBolMailGesture(browser);
  activation.isActive = false;
  assert.equal(delayed.take(),false);
  assert.equal(captureBolMailGesture(browser),null);
});

test('pickup attachments preserve original bytes, kind and request ID across a failed retry',async()=>{
  const {preparePickupFiles,filePickupAttachment} = await import('../../app/operator/pickupBol.js');
  const calls = [];
  const client = {rpc:async(name,args)=>{
    assert.equal(name,'rr_pickup_attachment_file');
    calls.push(args);
    if (calls.length===1) return {error:{code:'timeout'}};
    return {data:{id:'saved-'+args.p_kind,load_id:args.p_load_id,kind:args.p_kind==='bol'?'bol':'supporting',
      attachment_kind:args.p_kind,sha256:args.p_sha256}};
  }};
  for (const kind of ['bol','seal','cargo']) {
    const file = new File(['photo-'+kind],kind+'.jpg',{type:'image/jpeg'});
    const [ready] = await preparePickupFiles(file);
    assert.equal(ready,file);
    const save = () => filePickupAttachment(client,'load-a','pickup-2',ready,'request-'+kind,kind);
    if (kind==='bol') await assert.rejects(save(),/Could not confirm/);
    assert.equal((await save()).attachment_kind,kind);
    assert.equal(calls.at(-1).p_base64,Buffer.from('photo-'+kind).toString('base64'));
  }
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(calls.map(c=>c.p_kind),['bol','bol','seal','cargo']);
  const wrongKind = {rpc:async(name,args)=>({data:{id:'saved',kind:'supporting',load_id:args.p_load_id,
    attachment_kind:'cargo',sha256:args.p_sha256}})};
  await assert.rejects(filePickupAttachment(wrongKind,'load-a','pickup-2',new File(['a'],'a.jpg'),'id','seal'),/Could not confirm/);
  await assert.rejects(preparePickupFiles(new File(['x'],'danger.html',{type:'text/html'})),/Choose a PDF/);
});

test('large pickup PDFs split into ordered parts without losing or duplicating pages',async()=>{
  const {PDFDocument,PDFName} = await import('pdf-lib');
  const {preparePickupFiles} = await import('../../app/operator/pickupBol.js');
  const pdf = await PDFDocument.create();
  // Use different widths to verify page order after splitting, and raw, uncompressed streams for size.
  for (const width of [400,500,600]) {
    const page = pdf.addPage([width,700]);
    const stream = pdf.context.stream(new Uint8Array(1100000).fill(32));
    page.node.set(PDFName.of('Contents'),pdf.context.register(stream));
  }
  const original = new File([await pdf.save()],'pages.pdf',{type:'application/pdf'});
  assert.ok(original.size>MAX_BOL_BYTES);
  const parts = await preparePickupFiles(original);
  assert.ok(parts.length>1);
  const widths = [];
  for(const part of parts) {
    assert.equal(bolMime(part),'application/pdf');
    widths.push(...(await PDFDocument.load(await part.arrayBuffer())).getPages().map(p=>p.getWidth()));
  }
  assert.deepEqual(widths,[400,500,600]);
  pdf.catalog.set(PDFName.of('AcroForm'),pdf.context.obj({Fields:[]}));
  await assert.rejects(preparePickupFiles(new File([await pdf.save()],'form.pdf')),/Keep this form intact/);
});

test('dense BOL scans split only at page boundaries and retain every original in order', async () => {
  const {buildPickupScanParts}=await import('../../app/operator/pickupBol.js');
  const pages=Array.from({length:8},(_,i)=>i+1);
  const dense=async(input,label,purpose)=>{
    assert.equal(label,'Fixture');
    assert.equal(purpose,'bol');
    if (input.length > 2) throw Error('The complete BOL exceeds 2.9 MB.');
    return new File([input.join(',')],'sample.pdf',{type:'application/pdf'});
  };
  const parts=await buildPickupScanParts(pages,'Fixture',dense);
  assert.deepEqual(parts.map(p=>p.count),[2,2,2,2]);
  assert.deepEqual(await Promise.all(parts.map(p=>p.file.text())),['1,2','3,4','5,6','7,8']);
  await assert.rejects(buildPickupScanParts(pages,'Fixture',async()=>{throw Error('A scan is missing its image.');}),/missing its image/);
  await assert.rejects(buildPickupScanParts([1],'Fixture',async()=>{throw Error('The complete BOL exceeds 2.9 MB.');}),/exceeds/);
});
