import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument,decodePDFRawStream} from 'pdf-lib';
import {buildCompanyInvoicePacket as build} from '../../app/operator/companyInvoicePacket.js';

async function sample(width,count=1){
  const pdf=await PDFDocument.create();
  for(let i=0;i<count;i++)pdf.addPage([width+i,680]);
  return new File([await pdf.save()],'evidence.pdf',{type:'application/pdf'});
}

async function fixture(extra=[]){
  const files=new Map();
  const load={id:'L1',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',status:'delivered',
    broker_name:'Example Freight',load_number:'EX-005',gross_cents:325000,actual_delivery_date:'2026-11-23',
    pickup_address:'Joliet, IL',delivery_address:'Miami, FL',final_pod_id:'P3'};
  async function row(id,kind,width,pages=1){
    const file=await sample(width,pages);
    files.set(id,{file,corrected:false,revision:0});
    return {id,kind,load_id:load.id,is_ready:true,is_current:true,byte_size:file.size,
      sha256:createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex'),mime_type:file.type};
  }
  const ratecon=await row('R','ratecon',400,2);
  const documents=await Promise.all([row('P3','pod',530,2),row('P1','pod',510),row('P2','pod',520),row('X','pod',540)]);
  const notifications=documents.map(doc=>({document_id:doc.id,sha256:doc.sha256,addendum:false,
    review_status:doc.id==='X'?'REJECTED':'APPROVED',verified_for_billing:doc.id!=='X'}));
  for(const args of extra)documents.push(await row(...args));
  const draft={draft_id:'D',load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,
    gross_cents:load.gross_cents,status:'ready',blocking_reasons:[],notifications,
    deliveries:{total:3,covered:[3,1,2].map(delivery=>({delivery,document_id:'P'+delivery})),missing:[]}};
  return {load,draft,documents,ratecon,date:'2026-11-24',billing:{load_id:load.id,status:'none'},
    readFile:async doc=>files.get(doc.id)};
}

async function widths(packet){
  const pdf=await PDFDocument.load(await packet.file.arrayBuffer());
  assert.equal(packet.pageCount,pdf.getPageCount());
  assert.equal(pdf.getTitle(),packet.subject);
  return pdf.getPages().map(p=>p.getWidth());
}

test('one invoice, complete rate con, and only approved stop evidence in delivery order',async()=>{
  const input=await fixture();
  const result=await build(input);
  assert.equal(result.recipient,'ffg@firstlinefundinggroup.com');
  assert.equal(result.number,'NEX-EX-005');
  assert.equal(result.file.name,'NEX-EX-005.pdf');
  assert.equal(result.file.type,'application/pdf');
  assert.equal(result.subject,'Narta Express LLC | Invoice NEX-EX-005 | Load EX-005');
  assert.deepEqual(result.correctedIds,[]);
  assert.deepEqual([result.totalCents,result.extraCents,result.podCount],[325000,0,3]);
  assert.deepEqual(await widths(result),[612,400,401,510,520,530,531]);
  assert.deepEqual(result.attachments.map(item=>[item.id,item.kind]),[
    ['invoice','invoice'],['R','ratecon'],['P1','pod'],['P2','pod'],['P3','pod'],
  ]);
  const invoice=await PDFDocument.load(await result.attachments[0].file.arrayBuffer());
  assert.equal(invoice.getPageCount(),1,'Standalone invoice excludes rate confirmation and POD pages.');
  assert.equal(invoice.getTitle(),result.subject);
  for(const item of result.attachments.slice(1)){
    const doc=[input.ratecon,...input.documents].find(doc=>doc.id===item.id);
    const original=await input.readFile(doc);
    assert.deepEqual(new Uint8Array(await item.file.arrayBuffer()),new Uint8Array(await original.file.arrayBuffer()));
    assert.equal(item.sha256,doc.sha256);
  }
});

test('reopening unchanged reviewed documents produces the same invoice attachment for draft reuse',async()=>{
  const input=await fixture();
  const first=await build(input),second=await build(input);
  assert.equal(first.attachments[0].sha256,second.attachments[0].sha256);
  const invoice=await PDFDocument.load(await first.attachments[0].file.arrayBuffer(),{updateMetadata:false});
  assert.equal(invoice.getCreationDate().toISOString(),'2026-11-24T12:00:00.000Z');
  assert.equal(invoice.getModificationDate().toISOString(),'2026-11-24T12:00:00.000Z');
});

test('deduplicates explicitly shared proof and identifies reviewed scan revisions',async()=>{
  const input=await fixture();
  input.draft.deliveries.covered[2].document_id='P3';
  const corrected={file:await sample(570,2),corrected:true,revision:2};
  const result=await build({...input,readFile:doc=>doc.id==='P3'?corrected:input.readFile(doc)});
  assert.deepEqual(result.correctedIds,['P3']);
  assert.deepEqual(await widths(result),[612,400,401,510,570,571]);
});

test('blocks incomplete, unapproved, mismatched and previously billed loads before reading files',async()=>{
  const data=await fixture();
  for(const change of [
    i=>i.draft.status='pending_review',i=>i.billing.status='invoiced',i=>i.billing.status='paid',
    i=>i.billing.invoice_number='MANUAL-1',i=>i.draft.deliveries.covered.pop(),
    i=>i.documents.push({kind:'invoice',load_id:i.load.id,is_current:true,is_ready:true}),
    i=>i.draft.deliveries.covered[1].delivery=3,i=>i.draft.blocking_reasons.push('Review the rate'),
    i=>i.draft.notifications[1].verified_for_billing=false,i=>i.draft.notifications[1].addendum=true,
    i=>i.draft.notifications[2].sha256='a'.repeat(64),i=>i.draft.notifications[2].review_status='PENDING',
    i=>i.draft.notifications[2].load_id='L2',i=>i.draft.notifications.pop()&&i.draft.notifications.pop(),
    i=>i.documents[1].is_current=false,i=>i.documents[2].load_id='L2',i=>i.documents.push(i.documents[1]),
    i=>i.documents[1].is_ready=false,i=>i.documents[1].kind='bol',i=>i.ratecon.kind='pod',
    i=>i.ratecon.is_current=false,i=>i.ratecon.load_id='L2',i=>i.ratecon.sha256=i.documents[0].sha256,
    i=>i.load.final_pod_id='P2',i=>i.load.broker_name='Other',i=>i.load.status='assigned',
    i=>i.load.load_number='EX-006',i=>i.load.gross_cents++,i=>i.load.actual_delivery_date=null,
    i=>i.load.billing_channel='AMAZON_DIRECT',i=>i.date='2026-11-31',i=>i.date='2026-11-22'
  ]){
    const {readFile,...metadata}=data;
    const input=structuredClone(metadata);
    change(input);
    let reads=0;
    await assert.rejects(build({...input,readFile:doc=>{reads++;return readFile(doc);}}),String(change));
    assert.equal(reads,0,String(change));
  }
});

test('rejects a changed hash, unversioned replacement or repeated working copy',async()=>{
  const input=await fixture();
  const file=await sample(580);
  const other={file,revision:1,corrected:true};
  await assert.rejects(build({...input,ratecon:{...input.ratecon,sha256:'a'.repeat(64)}}),/changed/);
  await assert.rejects(build({...input,readFile:async()=>({...other,revision:0})}),/version/);
  await assert.rejects(build({...input,readFile:async()=>other}),/twice/);
});

// Read the rendered invoice text, independently of the JavaScript totals.
function invoiceText(pdf,index=0){
  const stream=pdf.getPage(index).node.Contents().lookup(0);
  const data=Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  return Array.from(data.matchAll(/<([a-f0-9]+)> Tj/gi),m=>Buffer.from(m[1],'hex').toString('latin1')).join('\n');
}
const broker={docId:'B',payer:'broker',treatment:'records',cents:14715,reference:'AB-123'};
const carrier={docId:'C',payer:'carrier',treatment:'reimburse',cents:29500,reference:'REF-207'};
const charges=receipts=>({freightCents:325000,lumperIncluded:false,confirmedOverride:false,receipts});

test('a broker-paid lumper goes to the factor for records at zero extra cost',async()=>{
  const input=await fixture([['B','supporting',562],['other','supporting',565]]);
  const out=await build({...input,charges:charges([broker])});
  assert.deepEqual(await widths(out),[612,400,401,510,520,530,531,562]);
  assert.deepEqual([out.totalCents,out.extraCents,out.podCount],[325000,0,3]);
  const pdf=await PDFDocument.load(await out.file.arrayBuffer());
  assert.equal(pdf.getSubject(),'Invoice NEX-EX-005 | 2026-11-24 | USD cents 325000');
  const lines=invoiceText(pdf);
  assert.ok(lines.includes('Broker paid / Records only\n$147.15\n$0.00\nReceipt attached / AB-123'));
  assert.ok(lines.includes('TOTAL DUE  /  USD\n$3,250.00'));
  assert.ok(!lines.includes('Expense reimbursement'));
});

test('adds carrier-paid amount once, includes complete receipt file and does not re-attach a POD',async()=>{
  const input=await fixture([['C','expense',550,2],['B','supporting',560]]);
  const embedded={docId:'P3',payer:'carrier',treatment:'included',cents:5500};
  const out=await build({...input,charges:charges([carrier,broker,embedded])});
  assert.deepEqual([out.totalCents,out.extraCents,out.podCount],[354500,29500,3]);
  assert.deepEqual(await widths(out),[612,400,401,510,520,530,531,550,551,560]);
  const pdf=await PDFDocument.load(await out.file.arrayBuffer());
  const lines=invoiceText(pdf);
  assert.ok(lines.includes('Expense reimbursement\n$295.00\nTOTAL DUE  /  USD\n$3,545.00'));
  assert.ok(lines.includes('Carrier paid / Included in freight\n$55.00\n$0.00\nIn signed POD'));
  assert.deepEqual([input.load.gross_cents,input.draft.gross_cents],[325000,325000]);
});

test('a confirmed correction changes the invoice only and an included lumper contributes zero',async()=>{
  const input=await fixture([['C','supporting',550]]);
  const correction={...charges([{...carrier,treatment:'included'}]),lumperIncluded:true,freightCents:335400};
  await assert.rejects(build({...input,charges:correction}),/Confirm the freight/);
  const out=await build({...input,charges:{...correction,confirmedOverride:true}});
  assert.deepEqual([out.totalCents,out.extraCents,input.load.gross_cents,input.draft.gross_cents],[335400,0,325000,325000]);
  const pdf=await PDFDocument.load(await out.file.arrayBuffer());
  assert.ok(invoiceText(pdf).includes('TOTAL DUE  /  USD\n$3,354.00'));
});

test('blocks missing or invalid payer decisions, duplicate receipts and stale sources before file reads',async()=>{
  for(const change of [
    i=>i.charges.receipts[0].payer='unknown',i=>i.charges.receipts[0].treatment='reimburse',
    i=>i.charges.receipts[1].treatment='records',i=>i.charges.lumperIncluded=true,
    i=>delete i.charges.lumperIncluded,i=>i.charges.receipts[1].cents=0,
    i=>i.charges.receipts[0].cents=-30,i=>i.charges.receipts[0].cents=1.5,
    i=>i.charges.receipts[1].cents=Number.MAX_SAFE_INTEGER,i=>i.charges.freightCents=0,
    i=>i.charges.receipts[1].reference='aB 123',i=>i.charges.receipts[0].reference='--',
    i=>i.charges.receipts[1].docId='B',i=>i.charges.receipts[1].docId='X',
    i=>i.charges.receipts[1].docId='missing',i=>i.charges.receipts[1].docId='R',
    i=>i.documents.at(-1).load_id='other',i=>i.documents.at(-1).is_current=false,
    i=>i.documents.at(-1).is_ready=false,i=>i.documents.at(-1).kind='fuel',
    i=>i.documents.at(-1).sha256=i.documents.at(-2).sha256,i=>i.documents.at(-1).sha256=i.ratecon.sha256,
  ]){
    const input=await fixture([['B','supporting',560],['C','expense',550]]);
    input.charges=charges([{...broker},{...carrier}]);
    change(input);
    let reads=0;
    await assert.rejects(build({...input,readFile:()=>{reads++;throw Error();}}),String(change));
    assert.equal(reads,0,String(change));
  }
});

test('keeps the total on the first sheet and paginates long lists of receipts',async()=>{
  const rows=Array.from({length:25},(_,i)=>['C'+i,'supporting',560+i]);
  const input=await fixture(rows);
  const receipts=rows.map(([docId],i)=>({...carrier,docId,cents:1001,reference:'R-'+i}));
  const out=await build({...input,charges:charges(receipts)});
  const pdf=await PDFDocument.load(await out.file.arrayBuffer());
  const coverCount=pdf.getPageCount()-rows.length-6;
  assert.ok(coverCount>1);
  assert.ok(invoiceText(pdf).includes('TOTAL DUE  /  USD\n$3,500.25'));
  assert.ok(invoiceText(pdf,coverCount-1).includes('Receipt attached / R-24'));
  assert.deepEqual((await widths(out)).slice(coverCount),[400,401,510,520,530,531,...rows.map(row=>row[2])]);
});

test('includes complete additional paperwork automatically without changing totals or signed POD coverage',async()=>{
  const input=await fixture([['S','supporting',590,2],['photo','supporting',595]]);
  Object.assign(input.documents.find(d=>d.id==='S'),{invoice_supplement:true,is_current:false});
  const out=await build(input);
  assert.deepEqual(await widths(out),[612,400,401,510,520,530,531,590,591]);
  assert.deepEqual([out.totalCents,out.extraCents,out.podCount],[325000,0,3]);
  const attachment=out.attachments.find(a=>a.id==='S');
  assert.equal(attachment.label,'Additional paperwork 1');
  assert.equal(attachment.required,true);
  assert.equal(attachment.sha256,input.documents.find(d=>d.id==='S').sha256);
  assert.equal(out.attachments.some(a=>a.id==='photo'),false);
});

test('includes supplemental evidence once when it also documents a recorded charge',async()=>{
  const input=await fixture([['B','supporting',590]]);
  Object.assign(input.documents.find(d=>d.id==='B'),{invoice_supplement:true,is_current:false});
  const out=await build({...input,charges:charges([broker])});
  assert.equal(out.attachments.filter(a=>a.id==='B').length,1);
  assert.equal(out.attachments.find(a=>a.id==='B').required,true);
  assert.equal(out.totalCents,325000);
});

test('additional paperwork cannot replace signed proof or admit invalid files',async()=>{
  for(const change of [
    i=>i.documents.at(-1).load_id='L2',i=>i.documents.at(-1).is_ready=false,
    i=>i.documents.at(-1).kind='pod',i=>i.documents.at(-1).sha256='invalid',
    i=>i.documents.at(-1).byte_size=0,i=>i.documents.at(-1).sha256=i.ratecon.sha256,
    i=>i.draft.deliveries.covered.pop(),i=>i.draft.notifications[1].verified_for_billing=false,
  ]){
    const input=await fixture([['S','supporting',590]]);
    Object.assign(input.documents.at(-1),{invoice_supplement:true,is_current:false});
    change(input);
    let reads=0;
    await assert.rejects(build({...input,readFile:()=>{reads++;throw Error();}}),String(change));
    assert.equal(reads,0,String(change));
  }
});
