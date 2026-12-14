import assert from 'node:assert/strict';
import test from 'node:test';
import {driverFuelAmount,driverFuelNote,freightWeek} from '../../app/operator/freightWeek.js';
import {settlementOverview} from '../../app/operator/settlementOverview.js';

const week='2026-11-30';
function base(override={}){
  return {week_start:week,operator_id:'driver-1',driver_name:'Test Driver',company_name:'Test Fleet',share_bps:9200,
    status:'draft',settlement_id:'test-week',loads:[],ledger:[],receipts:[],extras:[],schedules:[],reviews:[],...override};
}
function load(id,completed_at,overrides={}){
  return {id,load_number:id,broker_name:'Freight company',completed_at,all_stops_done:true,pod_complete:true,share_bps:9200,
    load_type:'FREIGHT',ledger_mode:'LEGACY_TOTAL',billing_channel:'FIRSTLINE_FACTORED',status:'picked_up',billing_status:'invoiced',
    gross_cents:10000,date_source:'stop',...overrides};
}
function receipt(id,issued_on=week){
  return {id,issued_on,sha256:id,is_ready:true,is_current:true};
}
function entry(id,entry_type,cents,overrides={}){
  return {id,settlement_id:'test-week',entry_type,amount_cents:cents,driver_effect_cents:cents,paid_by:'carrier',status:'POSTED',
    description:'Test '+id,source_reference:'test-'+id,...overrides};
}
const fuel=(id,cents,extra)=>entry(id,'FUEL',-cents,{source_wallet_document_id:id,status:'DRAFT',...extra});
const extra=(amount_cents,reference,kind='other')=>({description:'One-time charge',amount_cents,reference,kind});
const example=()=>base({
  loads:[load('A','2026-12-03T15:01:00Z',{date_source:'pod',gross_cents:390000,status:'assigned',ledger_mode:'ITEMIZED'}),
    load('B','2026-12-06T14:46:00Z',{gross_cents:670000}),
    load('C',null,{all_stops_done:false,pod_complete:false,billing_status:'none'})],
  receipts:[receipt('a'),receipt('b'),receipt('c'),receipt('d','2026-12-03')],
  ledger:[fuel('a',20187),fuel('b',10835),fuel('c',109806),fuel('d',94882)],
  schedules:[{kind:'insurance',weekly_cents:33300,paid_by:'carrier',first_week:week}],
});
test('two completed trips, four purchases, first insurance week and evidence-backed one-time costs',()=>{
  const raw=example(),unchanged=structuredClone(raw);
  const a=freightWeek(raw);
  assert.deepEqual([a.weekStart,a.weekEnd,a.statementDate],[week,'2026-12-06','2026-12-07']);
  assert.deepEqual([a.driverName,a.payee,a.loadCount,a.fuelCount],['Test Driver','Test Fleet',2,4]);
  assert.deepEqual([a.grossCents,a.feeCents,a.fuelCents,a.insuranceCents,a.netCents],[1060000,84800,235710,33300,706190]);
  assert.deepEqual(a.blockers,[]);
  assert.match(a.warnings.join(' '),/POD upload date/);
  assert.match(a.warnings.join(' '),/4 draft/);
  assert.match(a.warnings.join(' '),/fee-free/);
  const b=freightWeek(raw,{extras:[extra(10100,'LAB-001','drug_test'),extra(19999,'DEVICE-001','eld')]});
  assert.equal(b.netCents,706190-10100-19999);
  assert.equal(b.eldCents,0);
  assert.equal(b.netCents,b.lines.reduce((sum,l)=>sum+l.amountCents,0));
  assert.deepEqual(raw,unchanged);
});
test('Chicago Monday is inclusive and following Monday exclusive across DST and year boundaries',()=>{
  for(const [week_start,first,last] of [
    [week,'2026-11-30T06:00:00.000Z','2026-12-07T06:00:00.000Z'],
    ['2026-03-02','2026-03-02T06:00:00Z','2026-03-09T05:00:00Z'],
    ['2026-10-26','2026-10-26T05:00:00Z','2026-11-02T06:00:00Z'],
    ['2026-12-28','2026-12-28T06:00:00Z','2027-01-04T06:00:00Z'],
  ]){
    const before=ts=>new Date(Date.parse(ts)-1).toISOString();
    const m=freightWeek(base({week_start,loads:[load('before',before(first)),load('first',first),load('last',before(last)),load('after',last)]}));
    assert.deepEqual(m.lines.filter(l=>l.kind==='load').map(l=>l.label),['Load #first','Load #last']);
    assert.equal(m.weekEnd,new Date(Date.parse(last)-86400000).toISOString().slice(0,10));
  }
});
test('actual delivery controls the week even when upload arrived Monday',()=>{
  const m=freightWeek(base({loads:[load('A','2026-12-07T08:00:00-06:00',{actual_delivery_date:'2026-12-06',date_source:'actual'}),
    load('B','2026-12-06T01:00:00Z',{actual_delivery_date:'2026-12-07',date_source:'actual'})]}));
  assert.equal(m.loadCount,1);
  assert.equal(m.lines[0].label,'Load #A');
  assert.equal(m.lines[0].date,'2026-12-06');
});
test('partial deliveries, unbilled POD fallback, wrong week, cancelled and repeated trips do not generate earnings',()=>{
  const trip=load('1','2026-12-01T10:00:00Z');
  const m=freightWeek(base({loads:[trip,trip,{...trip,id:'sameNumber'},
    {...trip,id:'2',load_number:'2',all_stops_done:false},{...trip,id:'3',load_number:'3',date_source:'pod',billing_status:'none'},
    {...trip,id:'4',load_number:'4',prior_week:'2026-11-23'},{...trip,id:'5',load_number:'5',status:'cancelled'},
    {...trip,id:'6',load_number:'6',settlement_id:'other'},{...trip,id:'7',load_number:'7',billing_channel:'AMAZON_RELAY'}]}));
  assert.equal(m.loadCount,1);
  assert.ok(m.blockers.length>=4);
});
test('allocated load replaces estimate. Driver share rounds by ledger item, reimbursements are fee-free',()=>{
  const raw=base({loads:[load('trip','2026-12-06T10:00:00Z',{ledger_mode:'ITEMIZED',settlement_id:'test-week',gross_cents:1030,share_bps:9000})],
    ledger:[entry('f','FREIGHT',505,{load_id:'trip',fee_bps:1000,driver_effect_cents:455}),
      entry('s','FSC',505,{load_id:'trip',fee_bps:1000,driver_effect_cents:455}),
      entry('l','LUMPER_REIMBURSEMENT',20,{load_id:'trip'}),
      entry('p','LUMPER_PREPAID',-20,{load_id:'trip'})]});
  const m=freightWeek(raw);
  assert.deepEqual(m.blockers,[]);
  assert.deepEqual([m.loadCount,m.grossCents,m.feeCents,m.creditsCents,m.extrasCents,m.netCents],[1,1010,100,20,20,910]);
  raw.ledger[0].driver_effect_cents=454;
  assert.ok(freightWeek(raw).blockers.length);
});
test('do not charge a driver-paid purchase. Include fuel refunds and keep purchases visible',()=>{
  const m=freightWeek(base({receipts:[receipt('1'),receipt('2')],ledger:[
    fuel('1',4200),fuel('2',5000,{paid_by:'operator',amount_cents:5000,driver_effect_cents:0}),
    entry('c','CREDIT',100,{source_wallet_document_id:'1'}),entry('v','FUEL',-100,{status:'VOID'})]}));
  assert.deepEqual([m.fuelCount,m.fuelCents,m.driverFuelCents,m.fuelRefundCents,m.creditsCents,m.netCents],[2,4200,5000,100,100,-4100]);
  assert.deepEqual(m.blockers,[]);
  assert.match(m.warnings.join(' '),/No check/);
  assert.equal(m.driverFuelCount,1);
  assert.match(m.warnings.join(' '),/1 draft entry/);
  const rows=settlementOverview(m).rows;
  assert.deepEqual(rows.filter(r=>/fuel/i.test(r.id)).map(r=>[r.label,r.note,r.cents]),[
    ['Fuel · company paid','1 receipt',-4200],['Fuel · driver paid','1 receipt · $50.00 · $0 deducted',0]]);
});
test('a personal purchase is documentation only even when the office reports no deductible fuel',()=>{
  for(const status of ['DRAFT','POSTED']){
    const e=fuel('own',12345,{status,paid_by:'operator',amount_cents:'12345',driver_effect_cents:'0'});
    const row=base({receipts:[receipt('own')],ledger:[e],loads:[load('L','2026-12-02T13:00:00Z')],
      reviews:[{kind:'fuel',outcome:'none'}]});
    const m=freightWeek(row);
    assert.deepEqual(m.blockers,[]);
    assert.deepEqual(m.warnings,[]);
    assert.deepEqual([m.fuelCents,m.driverFuelCount,m.driverFuelCents,m.creditsCents,m.netCents],[0,1,12345,0,9200]);
    assert.equal(settlementOverview(m).netCents,9200);
    const line=m.lines.find(x=>x.kind==='fuel');
    assert.equal(line.amountCents,0);
    assert.equal(line.label,'Fuel · driver paid');
    assert.match(line.detail,/\$123\.45 · \$0 deducted/);
    assert.equal(driverFuelNote(driverFuelAmount(e),'Driver paid'),'Driver paid · $123.45 · $0 deducted');
    assert.equal(driverFuelNote(12345,'Diesel · $123.45'),'Diesel · $123.45 · $0 deducted');
    assert.ok(freightWeek({...row,reviews:[{kind:'fuel',outcome:'deferred'}]}).blockers.length);
    assert.ok(freightWeek({...row,ledger:[fuel('own',12345)]}).blockers.length);
  }
});
test('conflicting payer evidence never subtracts a personal receipt while waiting for review',()=>{
  const own=fuel('own',5000,{paid_by:'operator',amount_cents:5000,driver_effect_cents:0});
  const company=fuel('company',5000,{source_wallet_document_id:'own'});
  for(const ledger of [[company,own],[own,company]]){
    const m=freightWeek(base({receipts:[receipt('own')],ledger}));
    assert.match(m.blockers.join(' '),/duplicate fuel/);
    assert.deepEqual([m.driverFuelCount,m.fuelCents,m.netCents],[1,0,0]);
  }
  for(const field of [{paid_by:null},{amount_cents:-5000},{amount_cents:0},{driver_effect_cents:-5000},{status:'HELD'}]){
    const invalid={...own,...field};
    assert.equal(driverFuelAmount(invalid),null);
    const m=freightWeek(base({receipts:[receipt('own')],ledger:[invalid]}));
    assert.ok(m.blockers.length);
    assert.deepEqual([m.driverFuelCount,m.fuelCents,m.netCents],[0,0,0]);
  }
});
test('same receipt, duplicate hash, duplicate entry, stale date and pending amount always block',()=>{
  for(const [receipts,ledger] of [
    [[receipt('x')],[fuel('x',100),fuel('y',100,{source_wallet_document_id:'x'})]],
    [[receipt('x'),{...receipt('y'),sha256:'x'}],[fuel('x',100),fuel('y',100)]],
    [[receipt('x')],[fuel('x',100),fuel('x',100)]],
    [[receipt('x')],[fuel('x',100,{purchased_on:'2026-12-07'})]],
    [[receipt('x')],[fuel('x',100,{amount_cents:null})]],
    [[{...receipt('x'),is_ready:false}],[fuel('x',100)]],
    [[receipt('x')],[]],
  ]){
    const m=freightWeek(base({receipts,ledger}));
    assert.ok(m.blockers.length);
    assert.ok(m.fuelCents<=100,'never subtract two charges when evidence overlaps');
  }
});
test('a posted cost replaces the weekly projection. A new ELD rate begins at its effective Monday',()=>{
  const raw=example();
  raw.ledger.push(entry('ins','INSURANCE',-33300));
  raw.schedules.push({kind:'eld',weekly_cents:2750,paid_by:'carrier',first_week:'2026-12-07'});
  const m=freightWeek(raw);
  assert.deepEqual([m.insuranceCents,m.eldCents,m.netCents],[33300,0,706190]);
  assert.equal(m.lines.filter(l=>l.kind==='insurance').length,1);
  assert.deepEqual(m.blockers,[]);
  assert.ok(freightWeek(raw,{insuranceCents:30000}).blockers.length);
  const next=freightWeek(base({week_start:'2026-12-07',schedules:raw.schedules}));
  assert.equal(next.eldCents,2750);
  assert.equal(freightWeek(base({schedules:[{kind:'insurance',weekly_cents:11000,paid_by:'operator'}]})).insuranceCents,0);
  assert.equal(freightWeek(base(),{eldCents:1234,insuranceCents:33300}).netCents,-34534);
});
test('one-time reference cannot be re-entered or charged again after posting',()=>{
  const raw=base({extras:[extra(200,' Receipt-X '),extra(200,'receipt-x'),extra(120,'bonus','credit')]});
  const m=freightWeek(raw);
  assert.equal(m.netCents,-80);
  assert.ok(m.blockers.length);
  raw.ledger=[entry('1','OTHER',-200,{source_reference:'receipt-X'})];
  assert.equal(freightWeek(raw).netCents,-80);
  assert.equal(freightWeek(raw,{extras:[]}).netCents,-200);
});
test('invalid dates, money, locked weeks, held entries, and cross-driver references cannot issue a clean result',()=>{
  for(const week_start of ['2026-12-01','2026-02-30',''])assert.throws(()=>freightWeek(base({week_start})));
  for(const changed of [{status:'paid'},{status:'issued'},{receipts:null},{ledger:[entry('h','FUEL',-100,{status:'HELD'})]},
    {ledger:[entry('h','CREDIT',100,{operator_id:'driver-2'})]},{loads:[load('X','2026-12-02T13:00:00')]},
    {extras:[extra(1.5,'decimal')]},{extras:[extra(-100,'wrong sign')]},{extras:[extra(Number.MAX_SAFE_INTEGER,'too large')]}]){
    assert.ok(freightWeek(base(changed)).blockers.length);
  }
});
test('a same-day refund sorting before its purchase does not remove the fuel charge',()=>{
  const rows=[entry('c','CREDIT',200,{source_wallet_document_id:'r'}),fuel('r',1500)];
  const m=freightWeek(base({receipts:[receipt('r')],ledger:rows}));
  assert.equal(m.netCents,-1300);
  assert.equal(m.fuelCount,1);
  assert.deepEqual(m.blockers,[]);
});
test('a contract or another workflow cannot be overwritten in the weekly planner',()=>{
  const raw=base({schedules:[{kind:'insurance',weekly_cents:24600,paid_by:'carrier',source:'contract'}]});
  const m=freightWeek(raw,{insuranceCents:33300});
  assert.ok(m.blockers.length);
  assert.equal(m.insuranceCents,24600);
  assert.ok(freightWeek(base({eligible:false})).blockers.length);
  assert.ok(freightWeek(base({extras:[extra(300,'weekly/0001')]})).blockers.length);
  assert.ok(freightWeek(base({reviews:[{kind:'fuel',outcome:'deferred'}]})).blockers.length);
});

test('authorized carry is counted once in the following week with its actual purchase date',()=>{
  const day='2026-12-06',next='2026-12-07';
  const r={...receipt('sun',day),deferred_to:next};
  const charge=fuel('sun',12567,{purchased_on:day});
  const raw=base({week_start:next,receipts:[r,receipt('mon',next)],ledger:[charge,fuel('mon',200)]});
  const m=freightWeek(raw);
  assert.deepEqual(m.blockers,[]);
  assert.deepEqual([m.fuelCount,m.fuelCents,m.netCents],[2,12767,-12767]);
  assert.deepEqual(m.lines.map(l=>l.date),[day,next]);
  assert.match(m.lines[0].label,/carried forward/);
  for(const changes of [{week_start:week},{receipts:[receipt('sun',day)]},{receipts:[{...r,issued_on:'2026-11-29'}]},
    {ledger:[{...charge,purchased_on:next}]},{ledger:[charge,{...charge,id:'second'}]}]){
    const failed=freightWeek({...raw,receipts:[r],ledger:[charge],...changes});
    assert.ok(failed.blockers.length);
    assert.ok(failed.fuelCents<=12567);
  }
});
