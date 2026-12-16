import test from 'node:test';
import assert from 'node:assert/strict';
import {compareDeposits,isProviderOnly,reconciliationInfo,reconciliationLabel} from '../../app/operator/invoiceReconciliation.js';
import {companyInvoiceOverview} from '../../app/operator/companyInvoiceOverview.js';

const now=Date.parse('2026-12-16T01:30:00Z');
const submitted='2026-12-14T12:02:00Z';
const evidence={cents:200000,autoLinked:true,recognizedAt:null,fundingReview:false};
const bill={status:'invoiced',source:'outlook',firstlineDelivery:'received',invoiced_at:submitted,load_id:'demo',
  invoice_total_cents:200000,invoice_number:'NEX-123',reconciliation:evidence};
const load={id:'demo',load_number:'123',billing_channel:'FIRSTLINE_FACTORED',status:'delivered',gross_cents:195000,billing:bill};
const snapshot=patch=>companyInvoiceOverview({drivers:[{operatorId:'op',operator:{company_name:'Demo'},name:'A',loads:[{...load,billing:{...bill,...patch}}]}]},{});
const rows=snapshot({}).rows;
const sample='NEX-123,1940.50,59.50,2026-12-15';
const compare=(input,records=rows)=>compareDeposits(input,records,now);

test('owner billing projection distinguishes verified funding, manual payment and recorded receipt',()=>{
  const received=reconciliationInfo(bill);
  assert.equal(received.receipt,'linked');
  assert.equal(received.payment,'');
  assert.equal(reconciliationInfo({...bill,reconciliation:{...evidence,autoLinked:false}}).receipt,'recorded');
  assert.equal(reconciliationInfo({...bill,status:'paid',source:'funding'}).payment,'funded');
  assert.equal(reconciliationInfo({...bill,status:'paid',source:'manual'}).payment,'paid');
  assert.equal(reconciliationInfo({...bill,reconciliation:{...evidence,fundingReview:true}}).payment,'review');
  assert.equal(reconciliationInfo({...bill,reconciliation:null}),null);
  assert.equal(reconciliationInfo({...bill,reconciliation:{...evidence,cents:1}}),null);
  assert.equal(snapshot({}).openCents,200000);
  assert.equal(snapshot({status:'paid',source:'funding',firstlineDelivery:null}).openCount,0);
});
test('recognized replies remain advisory, tied to current submission and never authorize a payment',()=>{
  const view=snapshot({firstlineDelivery:'pending',reconciliation:{...evidence,autoLinked:false,recognizedAt:'2026-12-14T12:03:00Z'}});
  assert.equal(view.rows[0].group,'pending');
  assert.match(reconciliationLabel(view.rows[0].reconciliation),/verify the original/i);
  assert.equal(compare(sample,view.rows)[0].match,false);
  assert.equal(reconciliationInfo({...bill,firstlineDelivery:'pending',reconciliation:{...evidence,autoLinked:false,recognizedAt:'2026-12-13T17:00:00Z'}}).receipt,'');
});
test('strict invoice and cent match with date validation only proposes a review',()=>{
  const before=structuredClone(rows);
  const result=compare('Invoice,Deposit,Fee,Date\n'+sample);
  assert.deepEqual(result,[{index:1,number:'NEX-123',match:true,net:194050,fee:5950,day:'2026-12-15',operatorId:'op',loadId:'demo'}]);
  assert.equal(compare('nex-123\t2000\t0\t2026-12-14')[0].match,true);
  assert.deepEqual(rows,before);
});
test('unknown, duplicate and paid references, malformed cents, unsafe rows and stale dates never propose a match',()=>{
  for(const entry of [sample.replace('123','456'),sample.replace('123','1234'),sample.replace('1940.50','1940.51'),
    sample.replace('59.50','-59.50'),sample.replace('59.50','59.500'),sample.replace('123','=123'),sample.replace('12-15','12-13'),
    sample.replace('12-15','12-16'),sample.replace('12-15','11-31'),sample+',secret',sample+'\n'+sample]){
    assert.ok(compare(entry).every(x=>x.match===false));
  }
  assert.equal(compare(sample,[...rows,...rows])[0].match,false);
  for(const patch of [{status:'paid',source:'manual'},{firstlineDelivery:'failed'},{reconciliation:undefined}])
    assert.equal(compare(sample,snapshot(patch).rows)[0].match,false);
  assert.throws(()=>compare(Array(201).fill(sample).join('\n')));
  assert.throws(()=>compare(''));
});
test('only the exact current provider-only case leaves the reminder queue',()=>{
  const proof={module:'invoice_delivery',reason:'awaiting_provider',receiptOnFile:true,sourceNotRechecked:false};
  assert.ok(isProviderOnly(proof));
  for(const patch of [{module:'pickup_mail'},{reason:'bounced'},{reason:'bounce_recorded'},{sourceNotRechecked:true},
    {receiptOnFile:'true'},{receiptOnFile:false}])assert.equal(isProviderOnly({...proof,...patch}),false);
});
