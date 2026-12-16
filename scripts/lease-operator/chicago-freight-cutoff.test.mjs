import assert from 'node:assert/strict';
import test from 'node:test';
import {currentFreightWeek,freightWeek} from '../../app/operator/freightWeek.js';
import {parseMudflapReceipt} from '../../supabase/functions/rr-fuel-email-import/mudflap-receipt.js';

test('current Chicago freight period follows local noon across DST and preserves historical periods',()=>{
  for(const [instant,week] of [
    ['2026-12-14T16:00:00Z','2026-12-14'],
    ['2026-12-21T17:59:59Z','2026-12-14'],
    ['2026-12-21T18:00:00Z','2026-12-21'],
    ['2027-03-15T16:59:59Z','2027-03-08'],
    ['2027-03-15T17:00:00Z','2027-03-15'],
    ['2027-11-08T17:59:59Z','2027-11-01'],
    ['2027-11-08T18:00:00Z','2027-11-08']
  ])assert.equal(currentFreightWeek(new Date(instant)),week);
});

function fixture(){
  return {operator_id:'driver',week_start:'2026-12-14',status:'draft',settlement_id:'week',
    loads:[{id:'trip',load_number:'123',billing_channel:'FIRSTLINE_FACTORED',gross_cents:50000,share_bps:9200,
      status:'delivered',actual_delivery_date:'2026-12-21',delivery_date:'2026-12-21',cutoff_week:'2026-12-14',pod_complete:true}],
    receipts:[{id:'fuel',issued_on:'2026-12-21',cutoff_week:'2026-12-14',is_current:true,is_ready:true}],
    ledger:[{id:'charge',source_wallet_document_id:'fuel',entry_type:'FUEL',settlement_id:'week',status:'POSTED',
      purchased_on:'2026-12-21',paid_by:'carrier',amount_cents:-2000,driver_effect_cents:-2000}],
    schedules:[],extras:[],reviews:[]};
}
test('a morning delivery and charge stay on the actual Monday date in the closing week',()=>{
  const m=freightWeek(fixture());
  assert.deepEqual(m.blockers,[]);
  assert.equal(m.loadCount,1);
  assert.equal(m.fuelCount,1);
  assert.equal(m.netCents,44000);
  assert.ok(m.lines.every(l=>l.date==='2026-12-21'));
});
test('unknown or conflicting Monday clock blocks settlement without fabricating earnings or charges',()=>{
  for(const cutoff of [null,'2026-12-21']){
    const raw=fixture();
    raw.loads[0].cutoff_week=raw.receipts[0].cutoff_week=cutoff;
    const m=freightWeek(raw);
    assert.equal(m.grossCents,0);
    assert.equal(m.fuelCents,0);
    assert.ok(m.blockers.some(msg=>msg.includes('Monday charge')));
    assert.ok(m.blockers.some(msg=>msg.includes('Monday unload')));
  }
});
test('personal Monday fuel remains visible at zero deduction',()=>{
  const raw=fixture();
  Object.assign(raw.ledger[0],{amount_cents:2000,driver_effect_cents:0,paid_by:'operator'});
  const m=freightWeek(raw);
  assert.deepEqual(m.blockers,[]);
  assert.equal(m.netCents,46000);
  assert.equal(m.driverFuelCents,2000);
});
function receipt(clock=''){
  return parseMudflapReceipt({from:{emailAddress:{address:'support@mudflapinc.com'}},
    subject:'Your Mudflap receipt for Test Plaza', receivedDateTime:'2026-12-21T20:00:00Z',
    body:{contentType:'text',content:['PURCHASE DATE','Monday, December 21, 2026',clock,'TRANSACTION ID','T123456789',
      'PURCHASED BY','Test Driver','Truck #:','0806','You made a purchase at the following stop:','Test Plaza',
      'DIESEL','GALLONS','10','TOTAL CHARGED','$30.00'].join('\n')}});
}
test('only a unique, explicit purchase clock with an offset is passed to finance',()=>{
  assert.equal(receipt('PURCHASE TIME 11:59 AM CST').purchasedAt,'2026-12-21T11:59:00-06:00');
  assert.equal(receipt('PURCHASE TIME 12:00:01 PM -0500').purchasedAt,'2026-12-21T12:00:01-05:00');
  assert.equal(receipt('PURCHASE TIME 12:00 AM EST').purchasedAt,'2026-12-21T00:00:00-05:00');
  for(const clock of ['', 'PURCHASE TIME 12:00 PM','PURCHASE TIME 28:00 UTC',
    'PURCHASE TIME 12:00 PM CST\nPURCHASE TIME 11:32 AM CST','EMAIL TIME 11:30 AM EST'])
    assert.equal(receipt(clock).purchasedAt,undefined);
});
