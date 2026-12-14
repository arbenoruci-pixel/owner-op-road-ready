import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementOverview} from '../../app/operator/settlementOverview.js';
const sample=()=>({
 grossCents:410000,feeCents:32800,fuelCents:264910,insuranceCents:33300,
 eldCents:0,extrasCents:0,creditsCents:0,netCents:78990,loadCount:2,fuelCount:4,
 lines:[
   {kind:'load',label:'Load #0565295',amountCents:280000},
   {kind:'load',label:'Load #39523755',amountCents:130000},
   {kind:'fee',label:'Carrier fee · 8%',amountCents:-22400},
   {kind:'fee',label:'Carrier fee · 8%',amountCents:-10400},
   {kind:'fuel',label:'Fuel · carried forward',amountCents:-68786},
   {kind:'fuel',label:'Fuel',amountCents:-20468},
   {kind:'fuel',label:'Fuel',amountCents:-80956},
   {kind:'fuel',label:'Fuel',amountCents:-94700},
   {kind:'insurance',label:'Insurance',amountCents:-33300},
 ]
});
test('clear Narta $789.90 estimate, with four recorded fuel receipts and one carry',()=>{
 const before=sample(),original=structuredClone(before);
 const result=settlementOverview(before,[]);
 assert.deepEqual(result.rows.map(r=>[r.id,r.cents]),[
  ['gross',410000],['fee',-32800],['fuel',-264910],['insurance',-33300],['eld',0]]);
 assert.equal(result.rows[1].label,'Narta fee (8%)');
 assert.match(result.rows[2].note,/4 receipts.*1 carried forward/);
 assert.equal(result.netCents,78990);
 assert.deepEqual(before,original,'Read-only display must never mutate data');
});
test('actual monthly ELD is shown separately once, never charged again',()=>{
 const m=sample(),extra={kind:'eld',description:'Peak ELD - December',reference:'PEAK-2026-12',amount_cents:12000};
 m.extrasCents=12000;m.netCents=66990;
 m.lines.push({kind:'deduction',label:extra.description,detail:'One time · '+extra.reference,amountCents:-12000});
 const x=settlementOverview(m,[extra]);
 assert.equal(x.rows.find(r=>r.id==='eld').cents,-12000);
 assert.equal(x.rows.some(r=>r.id==='other'),false);
 assert.equal(x.netCents,66990);
});
test('personal fuel is itemized once with its original amount and zero check impact',()=>{
 const m=sample();
 m.driverFuelCount=2;m.driverFuelCents=15830;m.fuelCount+=2;
 m.lines.push({kind:'fuel',label:'Fuel · driver paid',amountCents:0},{kind:'fuel',label:'Fuel · driver paid',amountCents:0});
 const {rows,netCents}=settlementOverview(m);
 assert.equal(rows.find(r=>r.id==='fuel').note,'4 receipts · 1 carried forward');
 assert.deepEqual(rows.find(r=>r.id==='driverFuel'),{id:'driverFuel',label:'Fuel · driver paid',
   note:'2 receipts · $158.30 · $0 deducted',cents:0});
 assert.equal(netCents,78990);
 assert.throws(()=>settlementOverview({...m,driverFuelCount:7}),/fuel receipts/);
 assert.throws(()=>settlementOverview({...m,driverFuelCents:-500}),/fuel receipts/);
});
test('credits and independent deductions reconcile against audited net',()=>{
 const m=sample();m.creditsCents=4500;m.extrasCents=2500;m.netCents=80990;
 m.lines.push({kind:'deduction',label:'Road service',detail:'One time · R001',amountCents:-2500},
              {kind:'credit',label:'Reimbursement',amountCents:4500});
 const x=settlementOverview(m,[]);
 assert.equal(x.rows.find(r=>r.id==='other').cents,-2500);
 assert.equal(x.rows.find(r=>r.id==='credits').cents,4500);
 assert.equal(x.netCents,80990);
});
test('unreconciled or invented money fails instead of displaying a misleading check',()=>{
 const m=sample();m.netCents=78991;
 assert.throws(()=>settlementOverview(m,[]),/does not match/);
 assert.throws(()=>settlementOverview({...sample(),fuelCents:null},[]),/Review settlement/);
});
