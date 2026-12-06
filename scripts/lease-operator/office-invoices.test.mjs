import test from 'node:test';
import assert from 'node:assert/strict';
import {canPrepareDraft,invoiceReview,withOfficeBilling} from '../../app/operator/officeInvoices.js';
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
