// Actual React invoice steps and packet generation; every account/provider call
// is synthetic. The browser can reach only this loopback fixture server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
import {PDFDocument} from 'pdf-lib';
const require=createRequire(import.meta.url),root=process.cwd();
const {transformSync}=require('next/dist/build/swc/index.js');
const real=new Set([
 'InvoiceWizard.jsx','InvoicePacket.jsx','FirstLineDelivery.jsx','invoiceWizard.js','companyInvoicePacket.js',
 'invoiceEmailHandoff.js','companyScanStore.js','officeInvoices.js','companyBilling.js','loadIdentity.js',
 'financials.js','deliveryLumper.js','lumperRate.js','lumperChoice.js','invoiceAutomationReview.js',
].map(name=>'/app/operator/'+name));
const shared=new Set(['/supabase/functions/_shared/invoice-evidence.js','/supabase/functions/_shared/invoice-packet-core.js']);
const mocks={
 '/app/operator/portalData.js':`export const usd=c=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
 export async function rows(q){const r=await q;if(r.error)throw Error('query');return r.data;}
 export async function loadOriginal(client,doc){const file=fixture.files.get(doc.id);if(!file)throw Error('fixture_source');return file;}`,
 '/app/operator/PortalSession.jsx':'export const usePortalClient=()=>fixture.client;',
 '/app/operator/driverRecordUpload.js':`export const sha256=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');`,
 '/app/operator/companyInvoiceReader.js':`export const readInvoiceDocument=async()=>({cents:200000,source:'pdf',page:1,label:'Total Carrier Pay',lumperIncluded:false});`,
 '/app/operator/CompanyDocumentViewer.jsx':`export default function Viewer({onClose}){return React.createElement('div',{role:'dialog'},React.createElement('button',{onClick:onClose},'Close preview'));} export const downloadOriginal=()=>{fixture.downloads++;};`,
 '/app/operator/CompanyBilling.jsx':'export default function Billing(){return null;}',
 '/app/operator/RevisedLumperRate.jsx':'export default function Revised(){return null;}',
 '/app/operator/dotCache.js':'export const base64Bytes=()=>{throw Error("unexpected_upload");};',
 '/app/operator/pickupBol.js':'export const bolMime=()=>{throw Error("unexpected_upload");};',
 '/app/operator/operatorRequestDeadline.js':'export const requestWithDeadline=()=>{throw Error("unexpected_write");};',
};
const html=`<!doctype html><html><body><div id="root"></div>
<script src="/react.js"></script><script src="/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/react-shim.js","pdf-lib":"/pdf-lib.js"}}</script>
<script type="module">
import Wizard from '/app/operator/InvoiceWizard.jsx';
import {PDFDocument} from 'pdf-lib';
import {sha256} from '/app/operator/driverRecordUpload.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const load={id:id(1),operator_id:id(2),status:'delivered',gross_cents:200000,broker_name:'Synthetic Freight',load_number:'F-701',
 billing_channel:'FIRSTLINE_FACTORED',load_type:'FREIGHT',actual_delivery_date:'2026-12-13',final_pod_id:id(4),
 pickup_address:'Chicago, IL',delivery_address:'Madison, WI',cancelled_at:null};
const files=new Map(),documents=[];
for(const [n,kind] of [[3,'ratecon'],[4,'pod']]){
 const pdf=await PDFDocument.create();pdf.addPage([kind==='ratecon'?480:510,720]).drawText(kind+' synthetic F-701');
 const file=new File([await pdf.save()],kind+'.pdf',{type:'application/pdf'});files.set(id(n),file);
 documents.push({id:id(n),load_id:load.id,kind,file_name:file.name,byte_size:file.size,mime_type:file.type,
  sha256:await sha256(await file.arrayBuffer()),is_ready:true,is_current:true});
}
const billing={load_id:load.id,status:'none',source:'none',invoice_number:null,revision:0,can_edit:true};
const draft={draft_id:id(5),load_id:load.id,status:'ready',gross_cents:200000,broker_name:load.broker_name,load_number:load.load_number,
 updated_at:'2026-12-13T12:00:00Z',blocking_reasons:[],officeBilling:billing,notifications:[{document_id:id(4),sha256:documents[1].sha256,
 review_status:'APPROVED',verified_for_billing:true,addendum:false}],deliveries:{total:1,covered:[{delivery:1,document_id:id(4)}],missing:[]}};
window.fixture={load,draft,files,documents,sends:[],reconciles:[],approvals:[],revokes:[],calls:[],mode:'reported',lumperReads:0};
function autoState(){
 const active=['pending','preparing','ready','sending','submitted','review'].includes(fixture.autoStatus);
 const owner=!fixture.mode.startsWith('manager-');
 return {owner,enabled:fixture.mode.startsWith('auto-'),future_only:true,recipient:'ffg@firstlinefundinggroup.com',loads:[{
  load_id:load.id,status:fixture.autoStatus,blocking_reasons:[],manual_allowed:!active,
  can_review:owner&&!active&&fixture.mode.startsWith('auto-'),can_revoke:owner&&['pending','preparing','ready'].includes(fixture.autoStatus)}]};
}
Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files?.length>0});
Object.defineProperty(navigator,'share',{configurable:true,value:async({files})=>{fixture.nativeShares.push(files.map(file=>file.name));}});
const client={
 rpc:async(name,args)=>{
  fixture.calls.push(name);
  let data;
  switch(name){
   case 'rr_company_packet_status':data={status:fixture.mode==='review'?(fixture.reconciles.length?'accepted':'review'):'none',owner:!fixture.mode.startsWith('manager-'),claim_id:id(9),total_cents:200000};break;
   case 'rr_driver_delivery_lumpers':
    fixture.lumperReads++;
    if(fixture.mode==='read-failed'&&fixture.lumperReads===1)return {error:{message:'synthetic read failure'}};
    data=fixture.mode==='unreported'?[]:[{load_id:load.id,stop_key:'delivery-1',payer:'none'}];break;
   case 'rr_lumper_rate_status':data={load_id:load.id,requests:[],paid_cents:0,approval:null};break;
   case 'rr_company_scan_read':data={revision:fixture.scanRevision,corrected:false};break;
   case 'rr_company_resend_invoice_ready':data=true;break;
   case 'rr_company_billing_status':data=[billing];break;
   case 'rr_lease_pod_invoice_drafts':data=[draft];break;
   case 'rr_company_packet_reconcile':fixture.reconciles.push(args);data=true;break;
   case 'rr_company_auto_invoice_status':
    if(fixture.mode==='auto-unavailable'||fixture.autoUnavailable)return {error:{message:'synthetic status unavailable'}};
    data=autoState();break;
   case 'rr_company_auto_invoice_review':
    fixture.approvals.push(args);fixture.autoStatus='pending';
    if(fixture.mode==='auto-uncertain')return {error:{message:'synthetic lost approval response'}};
    data={status:'reviewed',blocking_reasons:[]};break;
   case 'rr_company_auto_invoice_revoke':fixture.revokes.push(args);fixture.autoStatus='held';data=autoState();break;
   default:throw Error('Unexpected RPC '+name);
  }
  return {data,error:null};
 },
 from:table=>{
  if(!['rr_lease_loads','rr_lease_documents'].includes(table))throw Error('Unexpected table '+table);
  const q={select:()=>q,eq:()=>q,in:()=>q,single:()=>q,then:resolve=>Promise.resolve({data:table==='rr_lease_loads'?load:documents,error:null}).then(resolve)};
  return q;
 },
 functions:{invoke:async(name,{body})=>{
  if(name!=='rr-company-packet-send')throw Error('Unexpected function '+name);
  fixture.sends.push(body);return {data:{status:'accepted'},error:null};
 }}
};
fixture.client=client;
const app=ReactDOM.createRoot(document.getElementById('root'));
window.start=mode=>{
 fixture.mode=mode;fixture.sends=[];fixture.reconciles=[];fixture.approvals=[];fixture.revokes=[];fixture.calls=[];fixture.lumperReads=0;
 fixture.autoStatus=['auto-queued','manager-queued'].includes(mode)?'pending':'none';fixture.autoUnavailable=false;fixture.scanRevision=0;fixture.downloads=0;fixture.nativeShares=[];
 ReactDOM.flushSync(()=>app.render(React.createElement(Wizard,{key:mode,client,draft,load,ratecon:documents[0],documents,
  onRefresh:()=>{},onView:()=>{throw Error('unexpected_preview');}})));
};
window.ready=true;
</script></body></html>`;
const server=http.createServer((req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Cache-Control','no-store');
 if(name==='/'){res.setHeader('Content-Type','text/html');res.end(html);return;}
 res.setHeader('Content-Type','text/javascript');
 if(name==='/react.js')res.end(fs.readFileSync('node_modules/react/umd/react.development.js'));
 else if(name==='/react-dom.js')res.end(fs.readFileSync('node_modules/react-dom/umd/react-dom.development.js'));
 else if(name==='/react-shim.js')res.end('export default window.React; export const {useState,useRef,useEffect,useMemo}=window.React;');
 else if(name==='/pdf-lib.js')res.end(fs.readFileSync('node_modules/pdf-lib/dist/pdf-lib.esm.js'));
 else if(Object.hasOwn(mocks,name))res.end(mocks[name]);
 else if(/^\/app\/operator\/[A-Za-z]+\.module\.css$/.test(name))res.end('export default {};');
 else if(real.has(name)||shared.has(name)){
  const source=fs.readFileSync(path.join(root,name),'utf8');
  res.end(name.endsWith('.jsx')?transformSync(source,{filename:name,jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',
   transform:{react:{runtime:'classic'}}},module:{type:'es6'}}).code:source);
 }else{res.statusCode=404;res.end('unexpected_module');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],external=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort();});
 await page.goto(origin);await page.waitForFunction(()=>window.ready);
 const next=()=>page.getByRole('button',{name:'Next',exact:true});
 for(const mode of ['reported','unreported','read-failed']){
  await page.evaluate(mode=>start(mode),mode);
  await next().click();
  await page.getByRole('heading',{name:'Who paid the lumper?'}).waitFor();
  if(mode==='read-failed'){
   await page.getByRole('alert').waitFor();assert.equal(await next().isDisabled(),true);
   await page.getByRole('button',{name:'Retry',exact:true}).click();
  }
  if(mode==='unreported'){
   assert.equal(await next().isDisabled(),true);
   await page.getByRole('button',{name:'No lumper',exact:true}).click();
  }else await page.getByText('Driver reported all deliveries.',{exact:false}).waitFor();
  await next().click();
  await page.getByText('Invoice ready',{exact:true}).waitFor();
  assert.equal(await page.getByText('$2,000.00',{exact:true}).count()>=1,true);
  assert.equal(await page.evaluate(()=>fixture.sends.length),0,'Preparing the PDF never sends it.');
  if(mode==='reported'){
   await page.getByRole('button',{name:'Email it myself'}).click();
   await page.getByText('Documents checked · Ready to open your email.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Open Outlook with attachments',exact:true}).isEnabled(),true);
   assert.equal(await page.evaluate(()=>fixture.sends.length),0,'Preparing a manual handoff never submits the invoice.');
   await page.getByRole('button',{name:'Close email options'}).click();
  }
  await page.getByRole('button',{name:'Send to FirstLine',exact:true}).click();
  await page.getByText(/Resend submitted the invoice/).waitFor();
  const sent=await page.evaluate(()=>fixture.sends);
  assert.equal(sent.length,1);assert.equal(sent[0].totalCents,200000);assert.equal(sent[0].freightCents,200000);
  assert.deepEqual(sent[0].receipts,[]);assert.equal(sent[0].approved,true);assert.equal(sent[0].sources.length,2);
  const pdf=await PDFDocument.load(Buffer.from(sent[0].pdf,'base64'));
  assert.deepEqual(pdf.getPages().map(p=>p.getWidth()),[612,480,510]);
  assert.equal(pdf.getSubject().endsWith('USD cents 200000'),true);
  assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0,'Accepted submission cannot send again.');
  assert.equal(await page.getByText('Paid',{exact:true}).count(),0,'Submission never becomes payment.');
  assert.equal(await page.evaluate(()=>fixture.reconciles.length),0);
 }
 await page.evaluate(()=>start('review'));
 await page.getByLabel('Invoice submission result').waitFor();
 assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0);
 await page.getByLabel('Invoice submission result').selectOption('sent');
 await page.getByLabel('Evidence reference').fill('short');
 assert.equal(await page.getByRole('button',{name:'Save submission result'}).isDisabled(),true);
 await page.getByLabel('Evidence reference').fill('Synthetic provider submission record');
 await page.getByRole('button',{name:'Save submission result'}).click();
 await page.getByText('Waiting for FirstLine',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>fixture.sends.length),0,'Reconciliation never sends an email.');
 assert.equal(await page.evaluate(()=>fixture.reconciles[0].p_sent),true);
 const openPacket=async mode=>{
  await page.evaluate(mode=>start(mode),mode);await next().click();
  await page.getByText('Driver reported all deliveries.',{exact:false}).waitFor();
  await next().click();await page.getByText('Invoice ready',{exact:true}).waitFor();
 };
 for(const mode of ['auto-approve','auto-uncertain']){
  await openPacket(mode);
  await page.getByText('Use automatic sending',{exact:true}).click();
  const signed=page.getByRole('checkbox',{name:'I reviewed the signed RateCon, signed PODs and all invoice charges.'});
  assert.equal(await signed.isDisabled(),true,'Automatic approval requires previewing the current packet.');
  await page.getByRole('button',{name:'Preview invoice & documents'}).click();
  await page.getByRole('button',{name:'Close preview'}).click();await signed.check();
  await page.getByRole('button',{name:'Allow automatic sending to FirstLine'}).click();
  if(mode==='auto-uncertain'){
   await page.getByText('Checking automatic approval',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0);
   await page.getByRole('button',{name:'Refresh automatic status'}).click();
  }
  await page.getByText('Queued for automatic submission',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Email it myself'}).count(),0);
  const automatic=await page.evaluate(()=>({approvals:fixture.approvals,documents:fixture.documents,sends:fixture.sends}));
  assert.equal(automatic.approvals.length,1);assert.equal(automatic.sends.length,0);
  assert.deepEqual(automatic.approvals[0].p_sources,automatic.documents.map(doc=>({id:doc.id,sha256:doc.sha256,revision:0})));
  assert.equal(automatic.approvals[0].p_signed,true);assert.equal(automatic.approvals[0].p_charges.freightCents,200000);
  assert.equal(automatic.approvals[0].p_charges.lumperDecision,'none');
  await page.getByRole('button',{name:'Preview invoice & documents'}).click();await page.getByRole('button',{name:'Close preview'}).click();
  await page.getByRole('button',{name:'Cancel automatic approval'}).click();
  await page.getByText('Automatic approval canceled for this invoice.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Send to FirstLine',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>fixture.revokes.length),1);assert.equal(await page.evaluate(()=>fixture.sends.length),0);
 }
 await openPacket('auto-queued');
 await page.getByText('Queued for automatic submission',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0,'Reopening an active auto queue cannot offer another send.');
 assert.equal(await page.getByRole('button',{name:'Email it myself'}).count(),0);
 await openPacket('auto-unavailable');
 await page.getByRole('button',{name:'Refresh automatic status'}).waitFor();
 await page.getByRole('button',{name:'Send to FirstLine',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Email it myself'}).count(),0,'Unknown automation status cannot offer a native handoff.');
 assert.equal(await page.getByText('Submit without email',{exact:true}).count(),0);
 await page.getByRole('button',{name:'Preview invoice & documents'}).click();await page.getByRole('button',{name:'Close preview'}).click();
 await page.getByText('Documents (3)',{exact:true}).click();
 await page.getByRole('button',{name:'Download Invoice',exact:true}).click();
 assert.equal(await page.evaluate(()=>fixture.downloads),1,'Status unavailability never blocks document access.');
 await openPacket('auto-changed');
 await page.getByText('Use automatic sending',{exact:true}).click();
 await page.getByRole('button',{name:'Preview invoice & documents'}).click();await page.getByRole('button',{name:'Close preview'}).click();
 await page.getByRole('checkbox',{name:'I reviewed the signed RateCon, signed PODs and all invoice charges.'}).check();
 await page.evaluate(()=>{fixture.scanRevision=1;});
 await page.getByRole('button',{name:'Allow automatic sending to FirstLine'}).click();
 await page.getByText('The invoice or a document changed. Refresh before sharing.',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>fixture.approvals.length),0,'A changed source revision cannot authorize automatic sending.');
 assert.equal(await page.evaluate(()=>fixture.sends.length),0);
 await openPacket('auto-status-loss');
 await page.getByRole('button',{name:'Email it myself'}).waitFor();
 await page.evaluate(()=>{fixture.autoUnavailable=true;});
 await page.getByRole('button',{name:'Email it myself'}).click();
 await page.getByRole('alert').filter({hasText:'Check automatic submission before sending another copy.'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Open Outlook with attachments',exact:true}).isDisabled(),true,
  'A stale known state cannot authorize a handoff when the fresh automation check fails.');
 assert.equal(await page.evaluate(()=>fixture.sends.length),0);
 await openPacket('manager-ready');
 await page.getByRole('button',{name:'Email it myself'}).click();
 await page.getByText('Documents checked · Ready to open your email.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Send to FirstLine',exact:true}).count(),0);
 assert.equal(await page.getByText('Use automatic sending',{exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Open Outlook with attachments',exact:true}).count(),0);
 await page.getByRole('button',{name:'Share selected files',exact:true}).click();
 await page.getByText('Finish in your email app',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>fixture.nativeShares.length),1);
 assert.equal(await page.evaluate(()=>fixture.nativeShares[0].length),3);
 assert.equal(await page.evaluate(()=>fixture.sends.length),0);
 assert.equal(await page.evaluate(()=>fixture.approvals.length+fixture.revokes.length),0);
 await openPacket('manager-queued');
 await page.getByText('Queued for automatic submission',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Email it myself'}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Cancel automatic approval'}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Preview invoice & documents'}).isEnabled(),true);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log('PASS actual invoice wizard: lumper reads/retry, full PDF, one mocked send, provider reconciliation, exact automatic approval, ambiguous result, revoke, queued reopen and unknown-state handoff guard.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
