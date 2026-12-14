import test from 'node:test';
import assert from 'node:assert/strict';
import {canPrepareDraft,invoiceReview,withOfficeBilling,invoiceQueueState,readOfficeInvoiceIndex} from '../../app/operator/officeInvoices.js';
const source={draft_id:'d',load_id:'a',load_number:'205',broker_name:'Sample',status:'ready',
  gross_cents:245000,blocking_reasons:[],deliveries:{total:3,covered:[1,2,3].map(delivery=>({delivery,document_id:'p'+delivery}))}};
const billing={status:'none',load_id:'a',revision:0,can_edit:true};
test('draft preview requires a verified rate, three distinct stops, and a current unbilled office record',()=>{
  assert.equal(canPrepareDraft(source,billing),true);
  for(const patch of [{gross_cents:0},{status:'pending_review'},{invoice_number:'EXT'},{load_number:'TEST-01'},
    {blocking_reasons:['Check rate']},{deliveries:{total:3,covered:source.deliveries.covered.slice(0,2)}},
    {deliveries:{total:3,covered:[1,2,2].map((delivery,i)=>({delivery,document_id:'file'+i}))}},
    {deliveries:{total:3,covered:[null,null,null]}}])assert.equal(canPrepareDraft({...source,...patch},billing),false);
  for(const row of [null,{...billing,load_id:'b'},{...billing,status:'paid'},{...billing,status:'invoiced'}])
    assert.equal(canPrepareDraft(source,row),false);
});
test('manual invoicing takes precedence while corrections remain visible',async()=>{
  const paid={...billing,status:'paid',invoice_number:'EXT-1'};
  const rows=await withOfficeBilling({rpc:async(name,args)=>{
    assert.equal(name,'rr_company_billing_status');assert.deepEqual(args,{p_load_ids:['a','b']});
    return {data:[paid]};}},[source,{...source,load_id:'b'}]);
  assert.deepEqual(invoiceReview(rows[0],rows[0].officeBilling),{phase:'recorded',label:'Paid',number:'EXT-1'});
  assert.equal(invoiceReview(rows[1],rows[1].officeBilling).phase,'unknown');
  assert.equal(invoiceReview({...source,status:'correction_review'},paid).phase,'correction');
  const [missing]=await withOfficeBilling({rpc:async()=>({error:{}})},[source]);
  assert.equal(missing.officeBilling,null);
});

test('one invoice queue per load: received, paid, failed, draft or unknown',()=>{
 const model=(row,changes={})=>({...source,...changes,officeBilling:row});
 const known={...billing,status:'invoiced',invoice_number:'NEX-205',source:'outlook'};
 assert.equal(invoiceQueueState(model({...known,firstlineDelivery:'received'})).queue,'invoiced');
 assert.equal(invoiceQueueState(model({...known,firstlineDelivery:'pending'})).queue,'invoiced');
 assert.deepEqual(invoiceQueueState(model({...known,firstlineDelivery:'failed'})),
   {queue:'action',state:'failed',label:'Invoice email failed · existing invoice',rank:0});
 assert.equal(invoiceQueueState(model({...known,status:'paid'})).queue,'paid');
 assert.equal(invoiceQueueState(model(billing)).state,'ready');
 assert.equal(invoiceQueueState(model(null)).state,'check');
 assert.equal(invoiceQueueState(model(billing,{draft_id:null,status:'pending_review'})).state,'paperwork');
 assert.equal(invoiceQueueState(model(billing,{invoice_pdf_saved:true})).state,'filed');
 for(const packet_status of ['accepted','sending','review']){
   assert.equal(invoiceQueueState(model(billing,{packet_status})).state,'check');
   assert.equal(canPrepareDraft({...source,packet_status},billing),false);
 }
 assert.equal(invoiceQueueState(model(billing,{load_number:'TEST-123'})).queue,'excluded');
 assert.equal(invoiceQueueState(model(billing,{load_status:'cancelled'})).queue,'excluded');
 assert.equal(invoiceQueueState(model(billing,{invoice_number:'OLD'})).state,'check');
 assert.equal(canPrepareDraft({...source,invoice_pdf_saved:true},billing),false);
});
test('invoice history includes load-driven records with no draft and the cursor never drops an older invoice',async()=>{
 const first=Array.from({length:100},(_,i)=>({...source,load_id:String(i).padStart(4,'0')}));
 const old={...source,load_id:'9999',draft_id:null,status:'factoring_recorded',invoice_number:'EXISTING'};
 const calls=[];
 const all=await readOfficeInvoiceIndex({rpc:async(name,args)=>{
  if(name==='rr_lease_pod_invoice_drafts'){
   calls.push(args.p_after_load_id);
   return {data:args.p_after_load_id? [old]:first};
  }
  return {data:args.p_load_ids.map(id=>({...billing,load_id:id,status:id==='9999'?'invoiced':'none'}))};
 }});
 assert.deepEqual(calls,[null,'0099']);
 assert.equal(all.length,101);
 assert.equal(invoiceQueueState(all.at(-1)).queue,'invoiced');
});
