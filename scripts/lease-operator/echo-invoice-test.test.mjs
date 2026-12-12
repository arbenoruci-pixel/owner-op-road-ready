import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {handlePacketSend} from '../../supabase/functions/rr-company-packet-send/worker.js';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {submitEchoInvoiceTest} from '../../supabase/functions/_shared/resend-invoice.js';
import {isEchoInvoiceLoad,isEchoInvoicePreview} from '../../app/operator/officeInvoices.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const loadId='55de9a3c-c09c-4712-8e46-4133dbc36e7a';
const rate='f1cb203f-3fab-4228-8f6d-2c248ef1048c',pod='ac5a3abf-d601-460b-9b73-99957ae828b0';
const number='NEX-70299718',date='2026-12-12',amount=200000;
const creds={enabled:true,sender:'docs@nartaexpress.com',key:'re_synthetic_key_123456789'};
const sources=[{id:rate,sha256:'a'.repeat(64),revision:0},{id:pod,sha256:'b'.repeat(64),revision:0}];
async function body(){
 const pdf=await PDFDocument.create();
 for(let i=0;i<3;i++)pdf.addPage();
 const font=await pdf.embedFont(StandardFonts.Helvetica);
 pdf.getPage(0).drawText('TEST COPY - DO NOT PROCESS',{x:30,y:700,font,size:12});
 pdf.setTitle('Narta Express LLC | Invoice '+number+' | Load 70299718');
 pdf.setAuthor('Narta Express LLC');pdf.setSubject('Invoice '+number+' | '+date+' | USD cents '+amount);
 const bytes=Buffer.from(await pdf.save());
 return {testOnly:true,loadId,number,date,approved:true,revision:1,grossCents:amount,freightCents:amount,totalCents:amount,
  sources,receipts:[],pdf:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')};
}
function harness({actor=owner,failed=true,scanRevision=0,wrongHash=false}={}){
 const calls=[],messages=[];
 const deps={getEnv:key=>key==='SUPABASE_URL'?project:'stub',async request(url,init={}){
   calls.push(url);
   if(url===project+'/auth/v1/user')return Response.json({id:actor});
   if(url.endsWith('/rr_company_resend_invoice_grant'))return Response.json(creds);
   if(url.endsWith('/rr_lease_pod_invoice_drafts'))return Response.json([{load_id:loadId,load_number:'70299718',load_status:'delivered',gross_cents:amount,
     deliveries:{total:1,covered:[{delivery:1,document_id:pod}]},blocking_reasons:[],
     notifications:[{document_id:pod,review_status:'APPROVED',verified_for_billing:true,addendum:false}]}]);
   if(url.endsWith('/rr_company_billing_status'))return Response.json([{load_id:loadId,status:'invoiced',invoice_number:number,firstlineDelivery:failed?'failed':'received',revision:1}]);
   if(url.includes('/rest/v1/rr_lease_documents?'))return Response.json(sources.map((s,i)=>({id:s.id,load_id:loadId,kind:i?'pod':'ratecon',sha256:wrongHash?'c'.repeat(64):s.sha256,is_current:true,is_ready:true})));
   if(url.endsWith('/rr_company_scan_read'))return Response.json({revision:scanRevision});
   if(url==='https://api.resend.com/emails'){messages.push({headers:init.headers,body:JSON.parse(init.body)});return Response.json({id:'00000000-0000-4000-8000-000000000009'});}
   throw Error('Unexpected operation '+url);
 }};
 const invoke=async v=>handlePacketSend(new Request(project+'/functions/v1/rr-company-packet-send',{method:'POST',headers:{origin:portal,Authorization:'Bearer synthetic-owner','Content-Type':'application/json'},body:JSON.stringify(v)}),deps);
 return {calls,messages,invoke};
}
test('Echo test goes only to verified Gmail and cannot write a production invoice',async()=>{
 const h=harness(),v=await body();
 const res=await h.invoke(v),out=await res.json();
 assert.equal(out.status,'test_submitted');
 assert.equal(h.messages.length,1);
 const m=h.messages[0];
 assert.deepEqual(m.body.to,['arbenoruci@gmail.com']);
 assert.equal(m.body.cc,undefined);
 assert.equal(m.body.from,'Narta Express LLC <docs@nartaexpress.com>');
 assert.match(m.body.subject,/^\[TEST\]/);
 assert.equal(m.body.attachments[0].filename,'TEST-NEX-70299718.pdf');
 assert.equal(m.body.attachments[0].content,v.pdf);
 assert.equal(m.headers['Idempotency-Key'],'narta-invoice-test:'+v.sha256);
 assert.ok(h.calls.every(x=>!/(packet_claim|packet_store|packet_finish|invoice_record|settlement)/.test(x)));
});
test('test rejects different owner, paid/received invoice, changed source, arbitrary address and wrong load',async()=>{
 for(const opts of [{actor:'other'},{failed:false},{scanRevision:1},{wrongHash:true}]){
   const h=harness(opts);await h.invoke(await body());assert.equal(h.messages.length,0);
 }
 for(const patch of [{loadId:'00000000-0000-4000-8000-000000000001'},{recipient:'someone@example.com'},{totalCents:210000}]){
   const h=harness();await h.invoke({...await body(),...patch});assert.equal(h.messages.length,0);
 }
});

test('clean rehearsal is scoped to the exact delivered Echo load and failed existing invoice',()=>{
 const load={id:loadId,load_number:'70299718',gross_cents:amount,status:'delivered'};
 const billing={load_id:loadId,status:'invoiced',firstlineDelivery:'failed'};
 assert.equal(isEchoInvoiceLoad(load),true);
 assert.equal(isEchoInvoiceLoad({...load,id:'another'}),false);
 assert.equal(isEchoInvoiceLoad({...load,status:'picked_up'}),false);
 assert.equal(isEchoInvoicePreview(load,billing),true);
 assert.equal(isEchoInvoicePreview({...load,load_status:'delivered',load_id:loadId},billing),true);
 for(const changed of [{id:'another'},{gross_cents:210000},{load_number:'other'},{status:'assigned'},{cancelled_at:date}])
  assert.equal(isEchoInvoicePreview({...load,...changed},billing),false);
 for(const changed of [{status:'paid'},{firstlineDelivery:'received'},{load_id:'another'}])
  assert.equal(isEchoInvoicePreview(load,{...billing,...changed}),false);
});

test('signature stamping changes only the selected RateCon copy, preserving PDF metadata and all pages',async()=>{
 const {stampRateSignature,signaturePlacement}=await import('../../app/operator/rateInvoiceSignature.js');
 const {degrees}=await import('pdf-lib');
 const pdf=await PDFDocument.create();
 pdf.addPage([600,800]);pdf.addPage([600,800]);pdf.addPage([600,800]);
 pdf.setTitle('Invoice test');pdf.setAuthor('Narta Express LLC');pdf.setSubject('Test only');
 const file=new File([await pdf.save()],'test.pdf',{type:'application/pdf'});
 const original=await file.arrayBuffer();
 const rect={left:.25,top:.5,width:.3,height:.1};
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=';
 const out=await stampRateSignature(file,{page:1,rect,png},{firstPage:1,pageCount:1});
 const parsed=await PDFDocument.load(await out.arrayBuffer());
 const before=await PDFDocument.load(original);
 assert.equal(parsed.getPageCount(),3);assert.equal(parsed.getTitle(),'Invoice test');
 assert.equal(parsed.getPage(0).node.Contents()?.size?.(),before.getPage(0).node.Contents()?.size?.());
 assert.ok(parsed.getPage(1).node.Contents());
 assert.equal(parsed.getPage(2).node.Contents()?.size?.(),before.getPage(2).node.Contents()?.size?.());
 assert.deepEqual(new Uint8Array(await file.arrayBuffer()),new Uint8Array(original));
 assert.deepEqual(signaturePlacement(before.getPage(1),rect),{x:150,y:320,width:180,height:80,angle:0});
 before.getPage(1).setRotation(degrees(90));
 assert.deepEqual(signaturePlacement(before.getPage(1),rect),{x:360,y:200,width:240,height:60,angle:90});
 await assert.rejects(stampRateSignature(file,{page:2,rect,png},{firstPage:1,pageCount:1}));
 await assert.rejects(stampRateSignature(file,{page:1,rect:{...rect,left:.9},png},{firstPage:1,pageCount:1}));
});
