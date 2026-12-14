import {test} from 'node:test';
import assert from 'node:assert/strict';
import {companyToday} from '../../app/operator/companyToday.js';
import {companyInvoiceOverview} from '../../app/operator/companyInvoiceOverview.js';

const operator={id:'driver',driver_name:'Office Driver',company_name:'Test Carrier'};
const load=(id,patch={})=>({id,operator_id:operator.id,load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',
  load_number:'L-'+id,broker_name:'Example Freight',status:'delivered',gross_cents:250000,...patch});
const bill=(load_id,patch={})=>({load_id,status:'invoiced',invoice_number:'INV-'+load_id,...patch});
function overview(data,query){
  return companyInvoiceOverview(companyToday({operators:[operator],...data}),data,query);
}

test('recent invoice values use saved amounts, count each load once and keep payment separate from receipt',()=>{
  const data={loads:['receipt','manual','mail','failed','paid','manual'].map(id=>load(id)),
    billing:[bill('receipt',{firstlineDelivery:'received',invoice_total_cents:267501}),
      bill('manual',{source:'manual'}),bill('mail',{source:'outlook'}),
      bill('failed',{firstlineDelivery:'failed'}),bill('paid',{status:'paid',source:'funding'})],
    drafts:[{load_id:'manual',status:'factoring_recorded',gross_cents:251000},
      {load_id:'receipt',status:'factoring_recorded',gross_cents:260000}]};
  const before=structuredClone(data);
  const view=overview(data);
  assert.equal(view.partial,false);
  assert.equal(view.openCount,4);
  assert.equal(view.openCents,1018501);
  assert.deepEqual(view.groups.map(g=>[g.key,g.count,g.cents]),[
    ['failed',1,250000],['pending',1,250000],['received',1,267501],['invoiced',1,251000],['paid',1,250000],
  ]);
  assert.deepEqual(data,before);
});

test('pending corrections, PDFs and legacy drafts require review without inventing new invoices',()=>{
  const data={loads:['draft','file','legacy','corrected','paid'].map(id=>load(id)),
    billing:[bill('draft',{status:'none',invoice_number:null}),bill('file',{status:'none',invoice_number:null}),
      bill('corrected',{status:'none',invoice_number:null}),bill('paid',{status:'paid'})],
    drafts:[{load_id:'draft',status:'pending_review'},{load_id:'file',invoice_pdf_saved:true},
      {load_id:'legacy',status:'factoring_recorded',invoice_number:'OLD'},
      {load_id:'corrected',status:'factoring_recorded',invoice_number:'REMOVED'},
      {load_id:'paid',status:'correction_review'}]};
  const view=overview(data);
  assert.equal(view.partial,true);
  assert.equal(view.openCount,0);
  assert.deepEqual(view.groups.map(g=>[g.key,g.count]),[['paid',1],['action',4]]);
  assert.ok(view.rows.every(row=>row.review));
  assert.match(view.rows.find(row=>row.load_id==='paid').label,/Paid.*correction/);
  assert.deepEqual(overview({...data,billingUnavailable:true}).groups,[{key:'action',count:5,cents:null}]);
  assert.equal(overview({loads:[],warnings:['Some load details could not be checked.']}).partial,true);
});

test('failed invoice edits, search, ordering and missing amounts stay within scope',()=>{
  const loads=[load('a',{gross_cents:null}),load('b',{delivery_address:'Madison'}),
    load('foreign',{operator_id:'outsider'}),load('test',{load_number:'TEST-01'}),load('cancelled',{status:'cancelled'}),
    load('staging',{status:'staging'}),load('direct',{billing_channel:'AMAZON_DIRECT'})];
  const data={loads,billing:loads.map(l=>bill(l.id,{invoiced_at:l.id==='a'?'2026-12-01':'2026-12-11'}))};
  const view=overview(data);
  assert.deepEqual(view.rows.map(r=>r.load_id),['b','a']);
  assert.equal(view.openCents,null);
  assert.equal(view.groups[0].cents,null);
  for(const q of ['#L-b',' INV-B ','madison'])assert.equal(overview(data,q).openCents,250000);
  assert.equal(overview(data,'office driver').openCount,2);
  assert.equal(overview(data,'TEST-01').rows.length,0);
  const next={...data,billing:[bill('a',{status:'paid'}),bill('b',{firstlineDelivery:'failed'})]};
  assert.equal(overview(next).openCents,250000);
  assert.equal(overview(next,'failed').rows[0].review,true);
});
