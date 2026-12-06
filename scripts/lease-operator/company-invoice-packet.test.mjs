import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {buildCompanyInvoicePacket as build} from '../../app/operator/companyInvoicePacket.js';

async function sample(width,count=1){
  const pdf=await PDFDocument.create();
  for(let i=0;i<count;i++)pdf.addPage([width+i,680]);
  return new File([await pdf.save()],'evidence.pdf',{type:'application/pdf'});
}

async function fixture(){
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
  assert.deepEqual(await widths(result),[612,400,401,510,520,530,531]);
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
