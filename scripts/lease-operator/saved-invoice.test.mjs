import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canEmailSavedInvoice,checkSavedInvoiceForEmail,createSavedInvoiceDraft,readSavedInvoice,savedInvoiceDraftReady,canSignSavedRate,canReviewSavedRate,readSavedRateRevision,checkSavedRateForEmail,readSavedInvoiceWithRate} from '../../app/operator/savedInvoice.js';

const load={id:'invoice-load',load_number:'31436-17550',gross_cents:360000};
const bytes=Buffer.from('%PDF-1.7\nInvoice NEX-31436-17550 | USD 3600.00\nRate confirmation and signed POD\n%%EOF');
const doc={id:'issued-pdf',load_id:load.id,kind:'invoice',file_name:'NEX-31436-17550.pdf',
  mime_type:'application/pdf',storage_backend:'database',chunk_count:1,byte_size:bytes.length,
  sha256:createHash('sha256').update(bytes).digest('hex'),is_current:true,is_ready:true};
const billing={load_id:load.id,status:'invoiced',revision:1,invoice_number:'NEX-31436-17550',
  invoice_total_cents:360000,source:'outlook',firstlineDelivery:'failed',can_edit:true,canConfirmDelivery:true};
function fixture({current=doc,fresh=billing,original=bytes,owner=true}={}){
  const calls=[];
  const client={
    from(table){
      assert.equal(table,'rr_lease_documents');const filters={};
      return {select(){return this;},eq(key,value){filters[key]=value;return this;},
        async single(){calls.push(['document',filters]);return {data:current};}};
    },
    async rpc(name,args){
      calls.push([name,args]);
      if(name==='rr_lease_download_chunk')return {data:original.toString('base64')};
      if(name==='rr_company_billing_status')return {data:[fresh]};
      if(name==='rr_company_packet_status')return {data:{status:'accepted',owner}};
      throw Error('Unexpected mutation or RPC '+name);
    },
  };
  return {client,calls};
}
test('owner can explicitly resend pending, failed and received invoices; paid and staff remain blocked',()=>{
  for(const firstlineDelivery of ['pending','received','failed',null])
    assert.equal(canEmailSavedInvoice({...billing,firstlineDelivery},load.id,true),true);
  assert.equal(canEmailSavedInvoice({...billing,status:'paid'},load.id,true),false);
  assert.equal(canEmailSavedInvoice(billing,'another-load',true),false);
  assert.equal(canEmailSavedInvoice({...billing,can_edit:false,canConfirmDelivery:false},load.id,true),false);
  assert.equal(canEmailSavedInvoice(billing,load.id,false),false);
  assert.equal(canEmailSavedInvoice({...billing,status:'none'},load.id,true),true);
});
test('reopening the $3600 issued PDF preserves its exact bytes and performs no billing writes',async()=>{
  const {client,calls}=fixture({fresh:{...billing,firstlineDelivery:'received'}});
  const file=await readSavedInvoice(client,load,doc);
  assert.equal(file.name,doc.file_name);assert.equal(file.type,'application/pdf');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  assert.deepEqual(calls.map(c=>c[0]),['document','rr_lease_download_chunk']);
});
test('manual sharing verifies current billing after downloading the original',async()=>{
  const {client,calls}=fixture();
  const file=await readSavedInvoice(client,load,doc,{forEmail:true,billing});
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  assert.deepEqual(calls.map(c=>c[0]),['document','rr_lease_download_chunk','rr_company_billing_status','rr_company_packet_status']);
});
test('changed billing, paid or revoked access prevents preparing an outdated copy',async()=>{
  for(const fresh of [{...billing,firstlineDelivery:'received'}, {...billing,firstlineDelivery:'pending'},
    {...billing,status:'paid',firstlineDelivery:null},{...billing,revision:2},{...billing,invoice_total_cents:365000},
    {...billing,can_edit:false,canConfirmDelivery:false}]){
    const {client}=fixture({fresh});
    await assert.rejects(readSavedInvoice(client,load,doc,{forEmail:true,billing}),/status or access changed/);
  }
  await assert.rejects(readSavedInvoice(fixture({owner:false}).client,load,doc,{forEmail:true,billing}),/status or access changed/);
  const received={...billing,firstlineDelivery:'received',canConfirmDelivery:false};
  await readSavedInvoice(fixture({fresh:received}).client,load,doc,{forEmail:true,billing:received});
});
test('replaced, foreign and corrupted files never become the saved invoice attachment',async()=>{
  for(const change of [{is_current:false},{sha256:'0'.repeat(64)},{load_id:'another-load'}]){
    const {client}=fixture({current:{...doc,...change}});
    await assert.rejects(readSavedInvoice(client,load,doc),/saved invoice changed/);
  }
  await assert.rejects(readSavedInvoice(fixture().client,load,{...doc,kind:'pod'}),/current saved invoice/);
  await assert.rejects(readSavedInvoice(fixture({original:Buffer.from('invalid')}).client,load,doc),/size differs/);
});
test('lightweight recheck validates immutable metadata and live owner without redownloading the PDF',async()=>{
  const {client,calls}=fixture();
  await checkSavedInvoiceForEmail(client,load,doc,billing);
  assert.deepEqual(calls.map(c=>c[0]),['document','rr_company_billing_status','rr_company_packet_status']);
});
test('resend request contains only server-verified invoice identifiers, never new financial amounts',async()=>{
  const calls=[],webLink='https://outlook.live.com/mail/0/deeplink/compose/fixture';
  const client={functions:{invoke:async(name,{body})=>{calls.push({name,body});return {data:{status:'ready',webLink,attachmentCount:1}};}}};
  assert.deepEqual(await createSavedInvoiceDraft(client,load,doc,billing),{status:'ready',webLink,attachmentCount:1});
  assert.deepEqual(calls,[{name:'rr-company-invoice-draft',body:{mode:'resend',loadId:load.id,documentId:doc.id,
    revision:1,sha256:doc.sha256,approved:true}}]);
});
test('only a verified Outlook draft with its single original PDF becomes ready',async()=>{
  for(const data of [{status:'ready',webLink:'https://evil.test/draft',attachmentCount:1},
    {status:'ready',webLink:'https://outlook.live.com/mail/draft',attachmentCount:0},
    {status:'ready',webLink:'https://outlook.live.com.evil.test/draft',attachmentCount:1}]){
    assert.deepEqual(await createSavedInvoiceDraft({functions:{invoke:async()=>({data})}},load,doc,billing),{status:'review'});
  }
  for(const status of ['needs_connection','denied','preparing','review','unavailable']){
    assert.equal((await createSavedInvoiceDraft({functions:{invoke:async()=>({data:{status}})}},load,doc,billing)).status,status);
  }
});
test('an earlier sent draft requires the returned claim for an explicit next copy',async()=>{
  const previousClaimId='00000000-0000-4000-8000-000000000071',calls=[];
  const client={functions:{invoke:async(name,{body})=>{calls.push(body);return {data:{status:'previous_sent',previousClaimId}};}}};
  assert.deepEqual(await createSavedInvoiceDraft(client,load,doc,billing),{status:'previous_sent',previousClaimId});
  await createSavedInvoiceDraft(client,load,doc,billing,{previousClaimId});
  assert.equal(calls[1].previousClaimId,previousClaimId);
});
test('a hanging or rejected draft request returns review so file fallback can remain usable',async()=>{
  assert.deepEqual(await createSavedInvoiceDraft({functions:{invoke:()=>new Promise(()=>{})}},load,doc,billing,{timeoutMs:5}),{status:'review'});
  assert.deepEqual(await createSavedInvoiceDraft({functions:{invoke:async()=>{throw Error('offline');}}},load,doc,billing),{status:'review'});
});
test('persisted draft readiness requires a recent verified link and the exact unpaid invoice context',async()=>{
  const now=Date.now(),row={load_id:load.id,status:'ready',webLink:'https://outlook.live.com/mail/draft',attachmentCount:1,
    checkedAt:new Date(now-1000).toISOString(),invoice_number:billing.invoice_number,documentId:doc.id,sha256:doc.sha256,revision:billing.revision};
  const client=data=>({rpc:async()=>({data:[data]})});
  assert.equal((await savedInvoiceDraftReady(client(row),load,doc,billing,now)).status,'ready');
  for(const change of [{checkedAt:new Date(now-300001).toISOString()},{checkedAt:new Date(now+60000).toISOString()},
    {documentId:'different'},{sha256:'0'.repeat(64)},{revision:2},{invoice_number:'different'},{attachmentCount:0},
    {webLink:'https://untrusted.test/draft'}])assert.equal(await savedInvoiceDraftReady(client({...row,...change}),load,doc,billing,now),null);
  assert.equal(await savedInvoiceDraftReady(client(row),load,doc,{...billing,status:'paid'},now),null);
});

const delivered={...load,status:'delivered',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED'};
const rateBytes=Buffer.from('%PDF-1.7\nOriginal rate confirmation\n%%EOF');
const signedBytes=Buffer.from('%PDF-1.7\nOwner reviewed rate copy with signature\n%%EOF');
const digest=value=>createHash('sha256').update(value).digest('hex');
const rate={...doc,id:'rate-original',kind:'ratecon',file_name:'RateCon.pdf',byte_size:rateBytes.length,sha256:digest(rateBytes)};
const signedMeta={revision:2,corrected:true,bytes:signedBytes.length,sha256:digest(signedBytes)};
function rateFixture({fresh=billing,owner=true,meta=signedMeta,currentRate=rate}={}){
  const calls=[];
  const client={from(table){
    assert.equal(table,'rr_lease_documents');const filters={};
    return {select(){return this;},eq(k,v){filters[k]=v;return this;},async single(){
      calls.push(['document',filters]);return {data:filters.id===rate.id?currentRate:doc};}};
  },async rpc(name,args){
    calls.push([name,args]);
    if(name==='rr_company_billing_status')return {data:[fresh]};
    if(name==='rr_company_packet_status')return {data:{status:'accepted',owner}};
    if(name==='rr_lease_download_chunk')return {data:(args.p_document_id===rate.id?rateBytes:bytes).toString('base64')};
    if(name==='rr_company_scan_read')return {data:args.p_index===undefined?meta:{body:signedBytes.toString('base64')}};
    throw Error('Unexpected mutation or RPC '+name);
  }};
  return {client,calls};
}
test('existing failed invoice permits owner RateCon review without opening a new invoice; paid and received do not permit signing',()=>{
  assert.equal(canSignSavedRate(delivered,billing,doc,rate),true);
  assert.equal(canSignSavedRate(delivered,{...billing,firstlineDelivery:'received'},doc,rate),false);
  assert.equal(canSignSavedRate(delivered,{...billing,firstlineDelivery:'pending'},doc,rate),false);
  assert.equal(canReviewSavedRate(delivered,{...billing,firstlineDelivery:'received'},doc,rate),true);
  for(const b of [{...billing,status:'paid'},{...billing,load_id:'other'},{...billing,can_edit:false,canConfirmDelivery:false}])
    assert.equal(canSignSavedRate(delivered,b,doc,rate),false);
  assert.equal(canSignSavedRate(delivered,billing,doc,{...rate,load_id:'other'}),false);
});
test('resend includes the exact archived invoice and verified latest signed RateCon; no billing or mail write',async()=>{
  const {client,calls}=rateFixture();
  const meta=await readSavedRateRevision(client,delivered,rate);
  assert.deepEqual(meta,signedMeta);
  const packet=await readSavedInvoiceWithRate(client,delivered,doc,billing,rate,meta);
  assert.deepEqual(Buffer.from(await packet.file.arrayBuffer()),bytes);
  assert.deepEqual(Buffer.from(await packet.rateFile.arrayBuffer()),signedBytes);
  assert.equal(packet.rateFile.name,billing.invoice_number+'-Updated-RateCon.pdf');
  assert.ok(calls.every(([name])=>['document','rr_company_billing_status','rr_company_packet_status','rr_lease_download_chunk','rr_company_scan_read'].includes(name)));
});
test('stale RateCon, changed billing and lost owner permission block the updated resend',async()=>{
  for(const options of [{fresh:{...billing,firstlineDelivery:'received'}},{owner:false},{meta:{...signedMeta,revision:3}},
    {currentRate:{...rate,sha256:'0'.repeat(64)}}]){
    await assert.rejects(checkSavedRateForEmail(rateFixture(options).client,delivered,doc,billing,rate,signedMeta),/changed|verify/);
  }
  const meta=await readSavedRateRevision(rateFixture({meta:{revision:0,corrected:false}}).client,delivered,rate);
  assert.deepEqual(meta,{revision:0,corrected:false,bytes:null,sha256:null});
  await assert.rejects(readSavedInvoiceWithRate(rateFixture().client,delivered,doc,billing,rate,meta),/No updated/);
});
