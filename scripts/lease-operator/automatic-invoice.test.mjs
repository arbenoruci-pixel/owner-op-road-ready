// Every document, account, transport and RPC in these tests is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument,PDFName,decodePDFRawStream} from 'pdf-lib';
import {buildAutomaticInvoice,runAutomaticInvoices} from '../../supabase/functions/_shared/automatic-invoice.js';
import {buildCompanyInvoicePacket} from '../../app/operator/companyInvoicePacket.js';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const lease=id(90),claim=id(91);
async function fixture(offset=0){
  const load={id:id(1+offset),load_number:'SYNTHETIC-'+(1+offset),broker_name:'Synthetic Freight',
    load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',status:'delivered',
    gross_cents:200000,actual_delivery_date:'2026-12-14',final_pod_id:id(3+offset),
    pickup_address:'Chicago, IL',delivery_address:'Madison, WI'};
  const files=[];
  async function doc(key,kind,width){
    const pdf=await PDFDocument.create();pdf.addPage([width,700]).drawText(kind+' original',{x:30,y:500});
    const bytes=await pdf.save();
    const record={id:id(key+offset),load_id:load.id,kind,mime_type:'application/pdf',byte_size:bytes.length,
      sha256:sha(bytes),is_current:true,is_ready:true};
    files.push({id:record.id,revision:0,corrected:false,backend:'inline',mime:record.mime_type,
      size:bytes.length,sha256:record.sha256,bytes:Buffer.from(bytes).toString('base64')});
    return record;
  }
  const ratecon=await doc(2,'ratecon',410),pod=await doc(3,'pod',520);
  // This is a previously confirmed office copy. The worker copies its ink;
  // it never decides where to sign or creates a signature.
  const signed=await PDFDocument.load(Buffer.from(files[0].bytes,'base64'));
  signed.getPage(0).drawText('Previously signed copy',{x:30,y:80});
  const bytes=await signed.save();
  Object.assign(files[0],{revision:2,corrected:true,size:bytes.length,sha256:sha(bytes),bytes:Buffer.from(bytes).toString('base64')});
  const draft={draft_id:id(4+offset),load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,
    gross_cents:load.gross_cents,status:'ready',packet_status:'none',blocking_reasons:[],
    deliveries:{total:1,covered:[{delivery:1,document_id:pod.id}],missing:[]},
    notifications:[{document_id:pod.id,sha256:pod.sha256,review_status:'APPROVED',verified_for_billing:true,addendum:false}]};
  return {status:'claimed',job_id:id(50+offset),files,input:{load,draft,ratecon,documents:[ratecon,pod],
    billing:{load_id:load.id,status:'none',revision:0},date:'2026-12-14',
    charges:{freightCents:load.gross_cents,confirmedOverride:false,lumperDecision:'none',lumperIncluded:false,receipts:[]}}};
}

function pageText(pdf,index){
  const streams=pdf.getPage(index).node.Contents();
  return Array.from({length:streams.size()},(_,i)=>Buffer.from(decodePDFRawStream(streams.lookup(i)).decode()).toString('latin1'))
    .flatMap(s=>Array.from(s.matchAll(/<([a-f0-9]+)> Tj/gi),m=>Buffer.from(m[1],'hex').toString('latin1'))).join('\n');
}

test('server uses the same invoice renderer and preserves complete current signed evidence',async()=>{
  const job=await fixture(),before=structuredClone(job),packet=await buildAutomaticInvoice(job);
  const browser=await buildCompanyInvoicePacket({...job.input,readFile:async doc=>{
    const file=job.files.find(x=>x.id===doc.id);
    return {revision:file.revision,corrected:file.corrected,
      file:new File([Buffer.from(file.bytes,'base64')],'source.pdf',{type:file.mime})};
  }});
  assert.equal(packet.sha256,sha(Buffer.from(packet.pdf,'base64')));
  assert.equal(packet.sha256,sha(new Uint8Array(await browser.file.arrayBuffer())));
  assert.equal(packet.totalCents,200000);
  assert.deepEqual(packet.sources,job.files.map(file=>({id:file.id,revision:file.revision,
    sha256:job.input.documents.find(doc=>doc.id===file.id).sha256})));
  const pdf=await PDFDocument.load(Buffer.from(packet.pdf,'base64'));
  assert.deepEqual(pdf.getPages().map(page=>page.getWidth()),[612,410,520]);
  assert.match(pageText(pdf,0),/\$2,000\.00/);
  assert.match(pageText(pdf,1),/Previously signed copy/);
  assert.match(pageText(pdf,2),/pod original/);
  assert.deepEqual(job,before,'Generation cannot edit approval, sources or load records.');
});

test('automatic generation rejects changed, missing or unreviewed evidence and uncertain charges',async()=>{
  for(const change of [
    j=>j.files[0].sha256='f'.repeat(64),j=>j.files[0].bytes=j.files[1].bytes,
    j=>j.files[0].revision=0,j=>j.files[0].backend='storage',j=>j.files.push({...j.files[0]}),
    j=>j.files[1].size++,j=>j.files.pop(),j=>j.files[1].corrected=true,
    j=>j.input.draft.deliveries.covered=[],j=>j.input.draft.notifications[0].verified_for_billing=false,
    j=>j.input.documents[1].is_current=false,j=>j.input.load.status='picked_up',
    j=>j.input.load.final_pod_id=id(45),j=>j.input.charges=undefined,
    j=>delete j.input.charges.lumperDecision,j=>delete j.input.charges.lumperIncluded,
    j=>j.input.charges.lumperDecision='carrier',
    j=>j.input.charges.freightCents++,j=>j.input.draft.packet_status='retry',
    j=>j.input.billing.status='invoiced',j=>j.input.testOnly=true,
  ]){
    const job=await fixture();change(job);
    await assert.rejects(buildAutomaticInvoice(job),String(change));
  }
  const image=await fixture();image.files[1].mime='image/png';
  await assert.rejects(buildAutomaticInvoice(image),/unsupported_document/);
  const large=await fixture();large.files[0].size=32*1024*1024+1;
  await assert.rejects(buildAutomaticInvoice(large),/packet_too_large/);
});

function harness(jobs,options={}){
  const calls=[],sends=[],finishes=[],packetFinishes=[],queue=[...jobs];
  let prepared=false,archived=false,started=false;
  const call=async(name,args)=>{
    calls.push([name,args]);
    if(name==='rr_company_auto_invoice_next')return queue.shift()||null;
    if(name==='rr_company_auto_invoice_ready'){
      if(options.readyLost)throw Error('lost ready response');
      prepared=true;return options.ready||'ready';
    }
    if(name==='rr_company_resend_invoice_grant')return {enabled:options.sender!==false,
      sender:'docs@nartaexpress.com',key:'re_synthetic_credentials_001'};
    if(name==='rr_company_auto_invoice_send_claim'){
      assert.equal(prepared,true,'Private READY bytes must be stored before a send claim.');
      if(options.gate)return {status:options.gate};
      if(started)return {status:'review'};
      started=true;
      return {status:'claimed',claim_id:claim,invoice_number:args.p_packet.number,
        load_number:args.p_packet.number.slice(4)};
    }
    if(name==='rr_company_packet_store'){
      assert.equal(started,true);assert.equal(args.p_claim_id,claim);archived=true;
      return options.archive!==false;
    }
    if(name==='rr_company_packet_begin_dispatch'){
      assert.equal(archived,true);assert.equal(args.p_claim_id,claim);return options.blocked?'blocked':'started';
    }
    if(name==='rr_company_resend_invoice_record')return options.receipt!==false;
    if(name==='rr_company_packet_finish'){packetFinishes.push(args.p_status);return options.finish!==false;}
    if(name==='rr_company_auto_invoice_finish'){finishes.push(args);return true;}
    throw Error('Unexpected RPC '+name);
  };
  const request=async(url,init)=>{
    assert.equal(archived,true,'Exact invoice must be archived before provider submission.');
    assert.equal(url,'https://api.resend.com/emails');
    assert.equal(init.headers['Idempotency-Key'],'narta-invoice:'+claim);
    const payload=JSON.parse(init.body);sends.push(payload);
    if(options.lost)throw Error('connection lost');
    return Response.json({id:id(92)});
  };
  return {call,request,calls,sends,finishes,packetFinishes};
}

test('automatic send reuses durable gated claim, exact archive and existing verified sender',async()=>{
  const job=await fixture(),h=harness([job]);
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.sends.length,1);
  assert.deepEqual(h.sends[0].to,['ffg@firstlinefundinggroup.com']);
  assert.deepEqual(h.sends[0].cc,['nartaexpress@hotmail.com']);
  assert.equal(h.sends[0].from,'Narta Express LLC <docs@nartaexpress.com>');
  assert.deepEqual(h.packetFinishes,['accepted']);
  assert.equal(h.finishes[0].p_status,'submitted');
  assert.ok(!h.calls.some(([name])=>name==='rr_company_packet_claim'),'Automation can claim only through its approval gate.');
});

test('disabled, revoked or changed approval never reaches the mail provider',async()=>{
  for(const gate of ['ready','disabled','held','stale','denied','review','accepted','sending']){
    const h=harness([await fixture()],{gate});
    await runAutomaticInvoices({...h,lease});
    assert.equal(h.sends.length,0,gate);
    assert.equal(h.calls.filter(([name])=>name==='rr_company_packet_store').length,0,gate);
    assert.equal(h.finishes[0].p_status,['ready','disabled','held'].includes(gate)?'ready':
      ['stale','denied'].includes(gate)?'held':'review',gate);
  }
});

test('missing sender or uncertain READY save causes a visible hold without claiming a send',async()=>{
  for(const options of [{sender:false},{readyLost:true},{ready:'stale'}]){
    const h=harness([await fixture()],options);
    await runAutomaticInvoices({...h,lease});
    assert.equal(h.sends.length,0);
    assert.ok(!h.calls.some(([name])=>name==='rr_company_auto_invoice_send_claim'));
    assert.equal(h.finishes.length,1);
    assert.equal(h.finishes[0].p_status,'held');
  }
});

test('a failed archive after reserving the invoice stays in review without email or automatic retry',async()=>{
  const h=harness([await fixture()],{archive:false});
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.sends.length,0);
  assert.deepEqual(h.packetFinishes,['retry']);
  assert.equal(h.finishes[0].p_status,'review');
  assert.equal(h.finishes[0].p_reason,'document_unavailable');
});

test('uncertain submission remains locked after bounded same-key recovery and cannot send on a later wake',async()=>{
  for(const options of [{lost:true},{receipt:false},{finish:false}]){
    const job=await fixture(),h=harness([job],options);
    await runAutomaticInvoices({...h,lease});
    assert.equal(h.sends.length,options.lost?2:1);
    if(options.lost)assert.deepEqual(h.sends[0],h.sends[1]);
    assert.equal(h.finishes[0].p_status,'review');
    // Even if a queue bug resurfaces the same job, the existing invoice claim
    // answers review and cannot produce another mail submission.
    const previous=h.call;
    let repeated=false;
    h.call=async(name,args)=>name==='rr_company_auto_invoice_next'&&!repeated
      ?(repeated=true,job):previous(name,args);
    await runAutomaticInvoices({...h,lease});
    assert.equal(h.sends.length,options.lost?2:1);
  }
});

test('generation failure is isolated and each wake processes at most two jobs',async()=>{
  const jobs=await Promise.all([fixture(),fixture(10),fixture(20)]);
  jobs[0].files[1].sha256='a'.repeat(64);
  const h=harness(jobs,{gate:'ready'});
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.calls.filter(([name])=>name==='rr_company_auto_invoice_next').length,2);
  assert.equal(h.finishes[0].p_status,'held');
  assert.equal(h.finishes[0].p_reason,'source_changed');
  assert.equal(h.finishes[1].p_status,'ready');
  assert.equal(h.sends.length,0);
});

test('invalid leases and duplicate queue claims cannot create work twice',async()=>{
  const job=await fixture(),h=harness([job,job],{gate:'ready'});
  await runAutomaticInvoices({...h,lease:'invalid'});assert.equal(h.calls.length,0);
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.calls.filter(([name])=>name==='rr_company_auto_invoice_ready').length,1);
});

test('an already held queue item does not hide the next eligible job in the same bounded wake',async()=>{
  const job=await fixture(),h=harness([{status:'held',job_id:id(70)},job],{gate:'ready'});
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.calls.filter(([name])=>name==='rr_company_auto_invoice_ready').length,1);
  assert.equal(h.finishes[0].p_status,'ready');
});

test('approved revised PDF and separate expense survive automatic invoice generation',async()=>{
 const job=await fixture();
 async function add(n,label){
  const pdf=await PDFDocument.create();pdf.addPage().drawText(label,{x:20,y:500});const bytes=await pdf.save();
  const record={id:id(n),load_id:job.input.load.id,kind:'supporting',mime_type:'application/pdf',byte_size:bytes.length,sha256:sha(bytes),is_current:true,is_ready:true};
  job.input.documents.push(record);job.files.push({id:record.id,revision:0,corrected:false,backend:'inline',mime:record.mime_type,size:bytes.length,sha256:record.sha256,bytes:Buffer.from(bytes).toString('base64')});
  return record.id;
 }
 const receipt=await add(80,'Reviewed gate receipt'),revised=await add(81,'Signed revised broker rate');
 Object.assign(job.input.charges,{lumperDecision:'carrier',revisedRateId:revised,receipts:[{docId:receipt,payer:'carrier',cents:3000,treatment:'reimburse'}]});
 const result=await buildAutomaticInvoice(job);
 assert.equal(result.totalCents,203000);assert.equal(result.sources.filter(x=>x.id===revised).length,1);
 job.files.pop();await assert.rejects(buildAutomaticInvoice(job),/source_changed/);
});

test('large scan stays byte-exact after inflate and goes to the provider just once',async()=>{
  const job=await fixture();
  const pdf=await PDFDocument.create(),page=pdf.addPage();
  // Generate a valid 13 MiB gray image with repeated and incompressible regions.
  // The combined result is larger than the former Graph and worker limits.
  const pixels=new Uint8Array(4096*3328);
  let seed=42;
  for(let i=0;i<5*1024*1024;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels[i]=seed>>>24;
  }
  const image=pdf.context.stream(pixels,{Type:'XObject',Subtype:'Image',Width:4096,Height:3328,
    ColorSpace:'DeviceGray',BitsPerComponent:8});
  const imageRef=pdf.context.register(image);
  page.node.setXObject(PDFName.of('Scan'),imageRef);
  page.node.addContentStream(pdf.context.register(pdf.context.stream('q 500 0 0 400 10 10 cm /Scan Do Q')));
  const bytes=await pdf.save(),hash=sha(bytes);
  Object.assign(job.files[1],{size:bytes.length,bytes:Buffer.from(bytes).toString('base64'),sha256:hash});
  Object.assign(job.input.documents[1],{byte_size:bytes.length,sha256:hash});
  job.input.draft.notifications[0].sha256=hash;
  const h=harness([job,job]);
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.sends.length,1);
  assert.equal(h.finishes[0].p_status,'submitted');
  const encoded=h.sends[0].attachments[0].content;
  assert.equal(h.calls.find(([m])=>m==='rr_company_packet_store')[1].p_pdf,encoded);
  const packed=Buffer.from(encoded,'base64');
  assert.ok(packed.length>4*1024*1024&&packed.length<bytes.length);
  const output=await PDFDocument.load(packed);
  assert.equal(output.getPageCount(),3);
  const xobjects=output.getPage(2).node.Resources().lookup(PDFName.of('XObject'));
  const scan=xobjects.lookup(PDFName.of('Scan'));
  assert.equal(sha(decodePDFRawStream(scan).decode()),sha(pixels));
});

test('an intervening hold at dispatch blocks the message even after archival',async()=>{
  const h=harness([await fixture()],{blocked:true});
  await runAutomaticInvoices({...h,lease});
  assert.equal(h.sends.length,0);
  assert.deepEqual(h.packetFinishes,['retry']);
  assert.equal(h.finishes[0].p_status,'review');
});
