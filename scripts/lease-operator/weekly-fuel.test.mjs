import assert from 'node:assert/strict';
import test from 'node:test';
import {fuelSummary, receiptGallons} from '../../app/operator/weeklyFuel.js';

const charge = {id:'expense1', kind:'fuel', amount_cents:'9301', reverses_id:null, wallet_document_id:'receipt1', description:'12.345 gal diesel; 2.5 gal DEF'};
const refund = {id:'expense2', kind:'fuel', amount_cents:'-150', reverses_id:'expense1', wallet_document_id:'receipt2', description:'Price refund for 12.345 gallons diesel'};
const receipt = id => ({id, category:'fuel_receipt'});

test('owner charges and duplicate records reconcile to net after a dollar-only price refund',()=>{
  const result=fuelSummary([charge,refund,{...charge},{...refund}],[receipt('receipt1'),receipt('receipt2'),receipt('new'),receipt('new')]);
  assert.deepEqual(result,{purchaseCents:9151n,purchases:1,refunds:1,priced:2,missingAmounts:0,fuel:12345,def:2500,incompleteVolumes:0,unmatched:1});
  assert.equal(fuelSummary([refund],[receipt('receipt2')]).purchaseCents,-150n);
});

test('leased operating cost follows payer signs, excludes general credits and includes verified fuel refunds',()=>{
  const leased=[
    {id:'1',kind:'fuel',paid_by:'carrier',amount_cents:'-4000',description:'5 gal diesel'},
    {id:'2',kind:'fuel',paid_by:'operator',amount_cents:'2050',description:'Diesel: 3.005 gallons'},
    {id:'3',kind:'credit',paid_by:'carrier',amount_cents:'501',wallet_document_id:'r'},
    {id:'4',kind:'credit',paid_by:'carrier',amount_cents:'300',evidence_reference:' Mudflap:refund-21'},
    {id:'5',kind:'credit',paid_by:'carrier',amount_cents:'100',description:'Maybe a fuel refund'},
    {id:'6',kind:'credit',paid_by:'carrier',amount_cents:'200',rr_lease_wallet_documents:{category:'fuel_receipt'}},
  ];
  const r=fuelSummary(leased,[receipt('r')]);
  assert.equal(r.purchaseCents,5049n);assert.equal(r.purchases,2);assert.equal(r.refunds,3);assert.equal(r.fuel,8005);
});

test('missing and unapproved amounts stay pending and repeated receipts remain distinct from financial entries',()=>{
  const r=fuelSummary([{...charge,amount_cents:null},{...charge,id:'pending',wallet_document_id:'p',intake_status:'DRAFT'},
    {id:'misc',kind:'insurance',wallet_document_id:'future'}],[receipt('receipt1'),receipt('p'),receipt('future')]);
  assert.equal(r.priced,0);assert.equal(r.missingAmounts,2);assert.equal(r.unmatched,1);
  assert.equal(r.purchases,1);assert.equal(r.fuel,12345);
});

test('explicit corrected volumes are signed and fuel and DEF quantities are never inferred from price',()=>{
  assert.deepEqual(receiptGallons('Diesel: 14.601 gal DEF: 2.125 gal'),{fuel:14601,def:2125,known:true});
  assert.deepEqual(receiptGallons('14.601 gal diesel 2.125 gal DEF'),{fuel:14601,def:2125,known:true});
  assert.deepEqual(receiptGallons('Diesel $4.89/gal. Charge $198.24.'),{fuel:0,def:0,known:false});
  assert.deepEqual(receiptGallons('10 gal diesel; 1 gal unclassified'),{fuel:10000,def:0,known:false});
  assert.deepEqual(receiptGallons('Source 5 gallons diesel. Adjustment: -2.170 gal diesel; −0.050 gal DEF.',{correction:true}),{fuel:-2170,def:-50,known:true});
  const r=fuelSummary([{...refund,description:'Volume correction -1.125 gal diesel.'}],[]);
  assert.equal(r.fuel,-1125);assert.equal(r.refunds,1);assert.equal(r.incompleteVolumes,0);
});
