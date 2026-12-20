import test from 'node:test';
import assert from 'node:assert/strict';
import {ownTruckOverview} from '../../app/operator/ownTruckOverview.js';

const sample=()=>({
 source:'carrier_own_truck',fee_bps:0,operator_id:'own-truck',week_start:'2026-12-07',
 gross_cents:1190000,expense_cents:166100,margin_cents:1023900,
 verified_loads:[
  {id:'l1',load_number:'3792759',service_date:'2026-12-07',gross_cents:400000},
  {id:'l2',load_number:'1599687',service_date:'2026-12-08',gross_cents:230000},
  {id:'l3',load_number:'31436-17550',service_date:'2026-12-09',gross_cents:360000},
  {id:'l4',load_number:'70299718',service_date:'2026-12-11',gross_cents:200000},
 ],
 expenses:[
  {id:'f1',kind:'fuel',date:'2026-12-07',amount_cents:52738},
  {id:'f2',kind:'fuel',date:'2026-12-09',amount_cents:45282},
  {id:'f3',kind:'fuel',date:'2026-12-10',amount_cents:68080}
 ],
 fuel_receipts:[
  {id:'fdoc1',issued_on:'2026-12-07',recorded:true},
  {id:'fdoc2',issued_on:'2026-12-09',recorded:true},
  {id:'fdoc3',issued_on:'2026-12-10',recorded:true}
 ],
 pending_loads:[{id:'unverified',load_number:'0784576',gross_cents:125000,stage:'assigned'}],
});
const activity={week_start:'2026-12-07',gross_cents:'1190000',expense_cents:'166100',margin_cents:'1023900',has_recorded_amounts:true};

const officeLine=(id,service_date,gross_cents,status='delivered')=>({
  id,load_number:id,service_date,gross_cents,status,load_type:'FREIGHT',basis:'office_paid',invoice_number:'NEX-'+id
});
function ownWeek(week_start,verified_loads,office_loads,gross_cents,expense_cents){
  return {week_start,verified_loads,office_loads,gross_cents,expense_cents,margin_cents:gross_cents-expense_cents,
    source:'carrier_own_truck',operator_id:'own-truck',fee_bps:0,pending_loads:[],fuel_receipts:[],
    expenses:[{id:'fuel',date:week_start,kind:'fuel',amount_cents:expense_cents}]};
}

test('Six office-paid deliveries restore $12,960 to their delivery weeks without changing document verification',()=>{
  const older=ownWeek('2026-11-23',[],[
    officeLine('921518','2026-11-23',260000),officeLine('132846713','2026-11-23',105000),
    officeLine('1696434','2026-11-24',216000),officeLine('1361580','2026-11-25',110000)
  ],691000,91573);
  const newer=ownWeek('2026-11-30',[
    {id:'v',load_number:'132979442',service_date:'2026-11-30',load_type:'FREIGHT',gross_cents:155000}
  ],[officeLine('S012140','2026-12-02',480000,'assigned'),officeLine('0784576','2026-12-03',125000,'assigned')],760000,151578);
  const original=structuredClone([older,newer]);
  const [a,b]=[older,newer].map(raw=>ownTruckOverview(raw,{...raw,has_recorded_amounts:true},'own-truck'));
  assert.deepEqual([a.grossCents,a.netCents,a.deliveryCount,a.verifiedLoads.length,a.officeLoads.length],[691000,599427,4,0,4]);
  assert.deepEqual([b.grossCents,b.netCents,b.deliveryCount,b.verifiedLoads.length,b.officeLoads.length],[760000,608422,3,1,2]);
  assert.deepEqual(b.rows.slice(0,2).map(r=>[r.label,r.cents]),[
    ['Document-verified freight',155000],['Office-recorded freight',605000]
  ]);
  assert.equal(a.rows[1].cents+b.rows[1].cents,1296000);
  assert.deepEqual([older,newer],original);
});

test('Office lines fail closed on duplicates, conflicts, invalid dates or an unsupported source',()=>{
  const line=officeLine('office','2026-12-02',480000,'assigned');
  const other=officeLine('other','2026-12-03',125000);
  const raw=ownWeek('2026-11-30',[],[line,other],605000,100);
  for(const patch of [{id:'other'},{load_number:' OTHER '},{invoice_number:' nex-OTHER '},
      {status:'cancelled'},{cancelled_at:'2026-12-04'},{load_type:'TONU'},{basis:null},
      {service_date:'2026-12-07'},{invoice_number:''},{gross_cents:0}]){
    assert.throws(()=>ownTruckOverview({...raw,office_loads:[{...line,...patch},other]}),/Review office/);
  }
  assert.throws(()=>ownTruckOverview({...raw,verified_loads:[line]}),/Review office/);
  assert.throws(()=>ownTruckOverview({...raw,pending_loads:[other]}),/Review office/);
  assert.throws(()=>ownTruckOverview({...raw,office_loads:[line]}),/do not match revenue/);
  assert.throws(()=>ownTruckOverview(raw,{...raw,gross_cents:0,has_recorded_amounts:true}),/changed/);
});

test('Phase 1 takes over once without turning TONU into a physical delivery',()=>{
  const prior=officeLine('complete','2026-12-02',480000);
  const raw=ownWeek('2026-11-30',[
    {id:prior.id,load_number:prior.load_number,service_date:prior.service_date,gross_cents:480000,load_type:'FREIGHT'},
    {id:'tonu',load_number:'cancellation',service_date:prior.service_date,gross_cents:10000,load_type:'TONU'}
  ],[],490000,100);
  const m=ownTruckOverview(raw);
  assert.equal(m.deliveryCount,1);
  assert.equal(m.loadCount,2);
  assert.equal(m.grossCents,490000);
  assert.equal(m.rows.some(row=>row.id==='office'),false);
});

test('Narta own truck shows the same week-by-week breakdown, minus only its actual fuel',()=>{
 const raw=sample(),original=structuredClone(raw);
 const m=ownTruckOverview(raw,activity,'own-truck');
 assert.equal(m.grossCents,1190000);
 assert.equal(m.expenseCents,166100);
 assert.equal(m.netCents,1023900);
 assert.equal(m.loadCount,4);
 assert.equal(m.fuelCount,3);
 assert.deepEqual(m.rows.map(r=>[r.id,r.cents]),[
  ['gross',1190000],['fee',0],['fuel',-166100],['insurance',0],['eld',0]
 ]);
 assert.match(m.rows[1].note,/own truck/i);
 assert.equal(m.pendingLoads.length,1);
 assert.equal(m.pendingLoads[0].gross_cents,125000);
 assert.deepEqual(raw,original,'No database or source modifications in the preview');
});

test('Real owner insurance, ELD and maintenance are categorized without inventing 8 percent fees',()=>{
 const raw=sample();
 raw.expenses.push({id:'insurance',date:'2026-12-08',kind:'insurance',amount_cents:33300});
 raw.expenses.push({id:'eld',date:'2026-12-09',kind:'eld',amount_cents:1299});
 raw.expenses.push({id:'service',date:'2026-12-11',kind:'maintenance',amount_cents:10000});
 raw.expense_cents=210699;raw.margin_cents=979301;
 const m=ownTruckOverview(raw,null,'own-truck');
 assert.deepEqual(m.rows.map(r=>[r.id,r.cents]),[
  ['gross',1190000],['fee',0],['fuel',-166100],['insurance',-33300],['eld',-1299],['other',-10000]
 ]);
 assert.equal(m.netCents,979301);
});

test('Credit and unlinked fuel receipt do not double deduct or invent a cost',()=>{
 const raw=sample();
 raw.expenses.push({id:'refund',date:'2026-12-11',kind:'fuel',amount_cents:-6000,reverses_id:'f2'});
 raw.expense_cents=160100;raw.margin_cents=1029900;
 raw.fuel_receipts.push({id:'new-not-booked',issued_on:'2026-12-12',recorded:false});
 const m=ownTruckOverview(raw);
 assert.equal(m.rows.find(r=>r.id==='fuel').cents,-166100);
 assert.equal(m.rows.find(r=>r.id==='credits').cents,6000);
 assert.deepEqual(m.unmatchedReceipts.map(d=>d.id),['new-not-booked']);
 assert.equal(m.netCents,1029900);
});

test('Original carrier margins and actual accounting period must reconcile',()=>{
 const raw=sample();
 assert.throws(()=>ownTruckOverview({...raw,margin_cents:1029900}),/does not reconcile/);
 assert.throws(()=>ownTruckOverview(raw,{...activity,gross_cents:'0'}),/changed/);
 assert.throws(()=>ownTruckOverview({...raw,fee_bps:800}),/does not match/);
 assert.throws(()=>ownTruckOverview({...raw,source:'leased_owner_operator'}),/does not match/);
 assert.throws(()=>ownTruckOverview(raw,null,'another-owner'),/does not match/);
 assert.throws(()=>ownTruckOverview({...raw,expense_cents:null}),/Check expenses/);
 assert.throws(()=>ownTruckOverview({...raw,verified_loads:[...raw.verified_loads,raw.verified_loads[0]]}),/Verify load week/);
 assert.throws(()=>ownTruckOverview({...raw,expenses:[...raw.expenses,{id:'outside',kind:'fuel',date:'2026-12-14',amount_cents:1}]}),/Review expense source/);
});

test('A newly added leased owner-operator keeps its own week and never inherits Narta truck margin',async()=>{
 const {readFile}=await import('node:fs/promises');
 const driver=await readFile(new URL('../../app/operator/DriverPay.jsx',import.meta.url),'utf8');
 const office=await readFile(new URL('../../app/operator/CompanyFreightWeek.jsx',import.meta.url),'utf8');
 assert.match(driver,/operator\.workspace_kind === 'leased'/);
 assert.match(driver,/rr_lease_week_work_index/);
 assert.match(office,/No verified FirstLine freight assigned to this driver yet/);
 assert.doesNotMatch(office,/if\(raw&&!raw\.eligible&&!initialWeek\)return children/);
});
