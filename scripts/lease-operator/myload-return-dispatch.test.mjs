import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';
import {buildAutomaticInvoice} from '../../supabase/functions/_shared/automatic-invoice.js';
import {submitPreparedCompanyInvoice} from '../../supabase/functions/rr-company-packet-send/worker.js';
import {reportReturn,linkReturnPhotos,returnInvoiceLabel} from '../../app/operator/productReturns.js';

// Everything here is synthetic. No network, mail or project credentials.
const guid=()=>crypto.randomUUID();
const load={id:guid(),load_number:'123456',broker_name:'Simulation',gross_cents:567800,load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',actual_delivery_date:'2026-12-18',status:'delivered'};
const documents=[],files=[];
for(const kind of ['ratecon','pod','supporting']){
  const d=await PDFDocument.create();d.addPage().drawText(kind);const bytes=await d.save();
  const id=guid(),sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'),mime='application/pdf';
  files.push({id,sha256,bytes:Buffer.from(bytes).toString('base64'),corrected:false,size:bytes.length,revision:0,mime,backend:'inline'});
  documents.push({kind,sha256,id,load_id:load.id,is_current:true,is_ready:true,byte_size:bytes.length,mime_type:mime});
}
const [ratecon,pod,receipt]=documents;
load.final_pod_id=pod.id;
const draft={load_id:load.id,draft_id:guid(),status:'ready',broker_name:load.broker_name,load_number:load.load_number,gross_cents:load.gross_cents,blocking_reasons:[],deliveries:{total:1,covered:[{delivery:1,document_id:pod.id}]},notifications:[{review_status:'APPROVED',verified_for_billing:true,document_id:pod.id,sha256:pod.sha256}]};
const billing={load_id:load.id,status:'none',revision:0};

const migration=await readFile(new URL('../../supabase/migrations/20261219184500_myload_invoice_return_boundary.sql',import.meta.url),'utf8');
async function packet(reference=null){
  const charges={freightCents:load.gross_cents,lumperDecision:'broker',lumperIncluded:false,
    receipts:[{docId:receipt.id,cents:5000,payer:'broker',treatment:'records',reference}],revisedRateId:null};
  return buildAutomaticInvoice({status:'claimed',job_id:guid(),files,
    input:{documents,ratecon,load,charges,draft,billing,date:'2026-12-19'}});
}
test('automatic broker receipt has canonical reference, no duplicate reimbursement',async()=>{
  assert.ok(migration.includes("'treatment','records','reference',null"));
  for(const ref of [null,'','LUM123']){
    const built=await packet(ref);
    assert.equal(built.receipts[0].reference,ref||null);
    assert.equal(built.totalCents,load.gross_cents);
    assert.equal(built.sources.length,3);
  }
});
test('return reports distinguish a confirmed hold, uncertainty, and an existing invoice',()=>{
  assert.match(returnInvoiceLabel({invoice_state:'return'}),/on hold/);
  for(const invoice_state of ['processing','invoiced',undefined])assert.doesNotMatch(returnInvoiceLabel({invoice_state}),/on hold/i);
  assert.match(returnInvoiceLabel({invoice_state:'invoiced'}),/Already invoiced/);
  assert.match(returnInvoiceLabel({invoice_state:'processing'}),/in progress/);
  assert.match(returnInvoiceLabel({}),/unconfirmed/);
});

for(const delay of [2,25])test('seven sequential photos at '+delay+'s each stay on one pending notice',async()=>{
  let now=0,due=120,reports=0,started=false,linked=[];
  const steps=[];
  const client={rpc(name,args){
    if(name==='rr_report_product_return'){
      reports++;
      return {data:{id:guid(),state:'queued',expected:7,photos:[],late_photos:[],own_request:true}};
    }
    assert.equal(name,'rr_product_return_photos');
    if(now>=due)return {data:false};
    linked=args.p_documents;
    due=now+(linked.length===7?0:120);
    return {data:true};
  }};
  const result=await reportReturn({client,loadId:load.id,note:'Return',files:Array.from({length:7},guid),requestId:guid(),
    onHold(){started=true;},onProgress(n){steps.push(n);},
    upload:async(_client,_id,category,file)=>{assert.ok(started);assert.equal(category,'return_photo');now+=delay;return [file];}});
  assert.equal(reports,1);assert.equal(result.missing,0);assert.equal(linked.length,7);
  assert.deepEqual(steps,[1,2,3,4,5,6,7]);assert.equal(due,now);
});
test('lost checkpoint is recovered on the next upload without resending first photo',async()=>{
  const row={id:guid(),expected:2,photos:[],late_photos:[]};
  let calls=0,uploads=0;
  const client={rpc(name,args){
    if(++calls===1)throw Error('lost');
    assert.deepEqual(args.p_documents,['a','b']);return {data:true};
  }};
  const result=await linkReturnPhotos({client,row,loadId:load.id,files:['a','b'],
    upload:async(_c,_l,_k,f)=>{uploads++;return [f];}});
  assert.equal(uploads,2);assert.equal(calls,2);assert.equal(result.missing,0);
});
test('late photos after a claim require review and never create another return',async()=>{
  const row={id:guid(),expected:2,photos:['saved'],late_photos:[]};
  const calls=[];
  const client={rpc(name){calls.push(name);return {data:false};}};
  const result=await linkReturnPhotos({client,row,loadId:load.id,files:['late'],upload:async()=>['late']});
  assert.ok(calls.length>0&&calls.every(n=>n==='rr_product_return_photos'));
  assert.equal(result.missing,1);
});
test('legacy response checkpoints only at completion',async()=>{
  let calls=0;
  const client={rpc(name,args){calls++;assert.equal(args.p_documents.length,2);return {data:true};}};
  const result=await linkReturnPhotos({client,row:{id:guid()},loadId:load.id,files:['a','b'],upload:async(_c,_l,_k,f)=>[f]});
  assert.equal(calls,1);assert.equal(result.missing,0);
});

for(const mode of ['holdBeforeStorage','holdAfterStorage','lostPermission','alreadyClaimed','providerRetry','normal']){
  test('final invoice dispatch / '+mode,async()=>{
    const pkt=await packet();
    const requests=[],operations=[];
    const claimId=guid();
    const call=async(name,args)=>{
      operations.push(name);
      if(name==='rr_company_resend_invoice_grant')return {enabled:true,sender:'docs@nartaexpress.com',key:'re_offline_not_real'};
      if(name==='rr_company_packet_store')return mode!=='holdBeforeStorage';
      if(name==='rr_company_packet_begin_dispatch'){
        assert.deepEqual(args,{p_claim_id:claimId,p_load_id:load.id,p_sha256:pkt.sha256});
        if(mode==='lostPermission')throw Error('unconfirmed');
        if(mode==='holdAfterStorage')return 'blocked';
        if(mode==='alreadyClaimed')return 'review';
        return 'started';
      }
      if(name==='rr_company_packet_finish'||name==='rr_company_resend_invoice_record')return true;
      throw Error('Unexpected RPC '+name);
    };
    const claim=async()=>({status:'claimed',claim_id:claimId,invoice_number:pkt.number,load_number:load.load_number});
    const request=async(_ignored,params)=>{
      operations.push('provider');
      requests.push([params.headers['Idempotency-Key'],params.body]);
      if(mode==='providerRetry'&&requests.length===1)throw Error('lost');
      return Response.json({id:guid()});
    };
    const result=await (await submitPreparedCompanyInvoice(pkt,{call,request},{claim})).json();
    assert.equal(requests.length,mode==='normal'?1:mode==='providerRetry'?2:0);
    if(requests.length===2)assert.deepEqual(requests[0],requests[1]);
    if(requests.length){
      assert.ok(operations.indexOf('rr_company_packet_begin_dispatch')>operations.indexOf('rr_company_packet_store'));
      assert.ok(operations.indexOf('rr_company_packet_begin_dispatch')<operations.indexOf('provider'));
      assert.equal(result.status,'accepted');
    }else assert.equal(result.status,mode.startsWith('hold')?'retry':'review');
  });
}
