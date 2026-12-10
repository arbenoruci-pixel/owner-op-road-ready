import test from 'node:test';
import assert from 'node:assert/strict';
import {rateSuggestionsForForm} from '../../app/operator/companyRateSuggestions.js';

const suggestion=(key,value,quote=value)=>({key,value,quote});
const apply=(suggestions,current={},options={},text=suggestions.map(s=>s.quote).join('\n'))=>rateSuggestionsForForm(suggestions,text,current,options);

test('explicit suggestions fill compatible empty fields with retained quotations',()=>{
  const suggestions=[
    suggestion('loadNumber','A-1234','Load # A-1234'),
    suggestion('totalRate','$2,000.00','Total carrier pay: $2,000.00'),
    suggestion('shipper','Example Warehouse','Shipper: Example Warehouse'),
    suggestion('consignee','Example Retailer','Consignee: Example Retailer'),
    suggestion('pickupDate','12/10/2026 13:00–15:00','Pickup: 12/10/2026 13:00–15:00'),
    suggestion('specialInstructions','Driver must check in at gate 4.'),
    suggestion('feeTerms','Late fee $150 with no notice.'),
  ];
  assert.deepEqual(apply(suggestions),{
    loadNumber:'A-1234',gross:'2000.00',pickupPlace:'Example Warehouse',deliveryPlace:'Example Retailer',
    pickupWindow:'Pickup: 12/10/2026 13:00–15:00',steps:'Driver must check in at gate 4.\nLate fee $150 with no notice.',
  });
});

test('parsed values and every user edit, including an intentionally cleared value, survive',()=>{
  const suggestions=[suggestion('loadNumber','A-1234','Load # A-1234'),suggestion('totalRate','2000','Total: $2000'),
    suggestion('specialInstructions','Check gate 4'),suggestion('shipper','Example Warehouse')];
  const current={loadNumber:'A-9999',gross:'',steps:'Call dispatcher',pickupPlace:''};
  const before=structuredClone(current);
  assert.deepEqual(apply(suggestions,current,{edited:new Set(['gross','pickupPlace'])}),{});
  assert.deepEqual(current,before);
});

test('conflicting values, unsupported field mappings and unlinked text stay in source review',()=>{
  const suggestions=[suggestion('loadNumber','A-1234','Load # A-1234'),suggestion('loadNumber','A-5555','Load # A-5555'),
    suggestion('totalRate','2000','Total: $2000'),suggestion('totalRate','3000','Total: $3000'),
    suggestion('carrier','Example Carrier'),suggestion('poNumber','PO-1','PO # PO-1'),
    suggestion('broker','Fake Broker'),suggestion('pickupDate','88/88/2026','Pickup: 88/88/2026')];
  assert.deepEqual(apply(suggestions),{});
  assert.deepEqual(apply([suggestion('loadNumber','A-1234','Load # A-1234')],{},{} ,'Different page'),{});
  assert.deepEqual(apply([suggestion('loadNumber','A-1234','Load # B-1234')]),{});
  assert.deepEqual(apply([suggestion('loadNumber','A-1234','Load # A-12345')]),{});
  assert.deepEqual(apply([suggestion('deliveryDate','12/10/2026','Pickup: 12/10/2026')]),{});
  assert.deepEqual(apply([suggestion('consignee','Example Warehouse','Shipper: Example Warehouse')]),{});
  assert.deepEqual(apply([suggestion('specialInstructions','Keep sealed','Keep sealed unless instructed otherwise')]),{});
});

test('rates need one explicit carrier total and never use fees, foreign currency or per-unit prices',()=>{
  for(const quote of ['Late fee: $500','Total penalty: $500','Total: $500 per mile','Total: CAD $500','Fuel surcharge: $500','Total: $500 + $50', 'Total: -$500']){
    assert.deepEqual(apply([suggestion('totalRate','$500',quote)]),{},quote);
  }
  assert.deepEqual(apply([suggestion('totalRate','500','Total: $500')],{},{allowTotal:false}),{});
  assert.deepEqual(apply([suggestion('totalRate','500','Total: $500'),suggestion('totalRate','500','Total: $500')]),{gross:'500.00'});
});

test('a truncated quote cannot remove source-line identity, currency, unit or fee context',()=>{
  for(const [item,line] of [
    [suggestion('loadNumber','A-1234','Load # A-1234'),'Load # A-12345'],
    [suggestion('loadNumber','A-1234','Load # A-1234'),'Previous Load # A-1234'],
    [suggestion('totalRate','$500','Total: $500'),'Total: $500 per mile'],
    [suggestion('totalRate','$500','Total: $500'),'Total: $500 CAD'],
    [suggestion('totalRate','$500','Total: $500'),'Late fee — Total: $500'],
    [suggestion('totalRate','$500','Total: $500'),'Total: $500 + $75'],
    [suggestion('shipper','Example Depot'),'Receiver: Example Depot'],
    [suggestion('pickupDate','12/11/2026'),'Delivery: 12/11/2026'],
    [suggestion('specialInstructions','Keep sealed'),'Keep sealed unless the receiver instructs otherwise'],
  ])assert.deepEqual(apply([item],{},{},line),{},line);
  assert.deepEqual(apply([suggestion('loadNumber','A-1234','Load # A-1234')],{}, {},'  Load # A-1234  '),{loadNumber:'A-1234'});
});

test('printed dates do not become appointment timestamps and route ambiguity blocks party/window placement',()=>{
  const suggestions=[suggestion('pickupDate','2026-12-10','Pickup date: 2026-12-10'),
    suggestion('deliveryDate','12/11/2026','Delivery date: 12/11/2026'),
    suggestion('shipper','Example Warehouse'),suggestion('consignee','Example Retailer')];
  const patch=apply(suggestions);
  assert.equal(patch.pickupWindow,'Pickup date: 2026-12-10');
  assert.equal(patch.deliveryWindow,'Delivery date: 12/11/2026');
  for(const key of ['pickupAt','deliveryAt','pickupTz','deliveryTz','operatorId','broker','pickup','delivery'])assert.equal(Object.hasOwn(patch,key),false);
  assert.deepEqual(apply(suggestions,{},{hasExtraStops:true}),{});
});
