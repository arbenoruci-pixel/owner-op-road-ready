import test from 'node:test';
import assert from 'node:assert/strict';
import {quarterDistance, quarterDistanceFingerprint, quarterComparisonCsv, quarterTruckOptions} from './quarterDistance.js';
const baseArgs={truck:'228',driverId:'owner',quarter:'2026-Q3',today:'2026-11-01'};
const state={activeDriverId:'owner',driver:{truck:'999'},manualMilesByDay:{'2026-07-01':0,'2026-07-02':100,'2026-07-03':8,'2026-07-04':75,'2026-07-05':12},
  formByDay:{'2026-07-02':{truck:'228'},'2026-07-03':{truck:'other'},'2026-07-05':{truck:'228'},'2026-07-06':{truck:'228'}},
  signatureByDay:{'2026-07-01':{signed:true,certificationContext:{form:{truck:'#228'}},certifiedContent:{miles:0}},
    '2026-07-05':{signed:true,certificationContext:{form:{truck:'other'}}},
    '2026-07-06':{signed:true,certifiedContent:{miles:0}}},
  teamLogbooksByDriverId:{owner:{manualMilesByDay:{'2026-07-12':880}},second:{manualMilesByDay:{'2026-08-03':20},formByDay:{'2026-08-03':{truck:'228'}}}}};
const row = (state,miles,truck='228')=>({date:'2026-07-01',periodEnd:'2026-09-30',truck,state,miles,provider:'Motive',fileName:'source.csv',sourceSha256:'abc',sourceDocumentId:'abc'});
const owner={mileageImports:[row('IL',81),row('IN',20),row('WI',251,'999')]};
const compare=(override={})=>quarterDistance({...baseArgs,owner,state,...override});
test('comparison retains original units, days and source subtotals without mutating signed records',()=>{
  const before=JSON.stringify({state,owner}); const r=compare();
  assert.equal(r.gatewayMiles,101);assert.equal(r.recordedMiles,100);assert.equal(r.difference,1);assert.deepEqual(r.unassignedDates,['2026-07-04','2026-07-05']);assert.deepEqual(r.missingDates,['2026-07-06']);
  assert.equal(r.quarterEnded,true);assert.equal(JSON.stringify({state,owner}),before);
  assert.ok(quarterTruckOptions({state,owner,driverId:'owner'}).includes('228'));
  assert.equal(compare({driverId:'second'}).recordedMiles,20);
  assert.equal(compare({driverId:''}).difference,null);assert.equal(compare({truck:''}).difference,null);
});
test('missing is distinct from evidence of zero, including a signed serializer default and cent-sized variances',()=>{
  const tiny=compare({owner:{mileageImports:[row('IL',100.001)]}});assert.equal(tiny.difference,.001);
  const empty=compare({owner:{}});assert.equal(empty.gatewayMiles,null);assert.equal(empty.difference,null);
  assert.equal(compare({state:{activeDriverId:'owner'}}).recordedMiles,null);
  const zero=compare({owner:{mileageImports:[row('IL',0)]}});assert.equal(zero.gatewayMiles,0);assert.equal(zero.difference,-100);
  const other=compare({owner:{mileageImports:[{...row('IL',180),provider:'Office spreadsheet'}]}});assert.equal(other.gatewayMiles,null);assert.equal(other.rows.length,1);
});
test('revised, unsourced and conflicting evidence is visible, tracked per truck and period and cannot certify an adjustment',async()=>{
  const conflict=compare({owner:{mileageImports:[row('IL',90),row('IL',92),row('IN',4)]}});
  assert.equal(conflict.conflicts.length,1);assert.equal(conflict.gatewayMiles,4);
  assert.equal(compare({owner:{mileageImports:[row('IL',3,'other'),row('IL',8,'other')]}}).conflicts.length,0);
  const baseline=compare(), split=compare({owner:{mileageImports:[row('IL',82),row('IN',19)]}}), corrected=compare({owner:{mileageImports:owner.mileageImports.map(r=>({...r,sourceSha256:'new'}))}});
  assert.equal(baseline.difference,split.difference);
  assert.notEqual(await quarterDistanceFingerprint(baseline),await quarterDistanceFingerprint(split));
  assert.notEqual(await quarterDistanceFingerprint(baseline),await quarterDistanceFingerprint(corrected));
  assert.equal(await quarterDistanceFingerprint(baseline),await quarterDistanceFingerprint(compare({owner:{mileageImports:[...owner.mileageImports].reverse()}})));
  const csv=quarterComparisonCsv(baseline,[{createdAt:1,reason:'Investigating',reference:'zip',note:'Check driver assignment',difference:1}]);
  assert.match(csv,/Unattributed saved log day/);assert.match(csv,/Check driver assignment/);assert.match(csv,/2026-07-06","","","/);
});

test('day intersection keeps offsetting discrepancies visible, distinguishes one-sided dates, and never spreads summaries across days',()=>{
  const day=(date,miles,ref)=>({...row('IL',miles),date,periodEnd:date,transactionId:ref});
  const r=compare({owner:{mileageImports:[day('2026-07-01',10,'a'),day('2026-07-02',90,'b'),day('2026-07-03',61,'c')]}});
  assert.equal(r.matchedDays.length,2);assert.equal(r.matchedDaysDifference,0);assert.deepEqual(r.matchedDays.map(d=>d.difference),[10,-10]);
  assert.equal(r.dailyComparison.find(d=>d.date==='2026-07-03').recordedMiles,null);
  assert.equal(compare().matchedDaysDifference,null);
  assert.match(quarterComparisonCsv(r),/Daily source comparison/);
});

test('a certified matched-day subtotal requires an explicit equal manual and signed value, including zero',()=>{
  const r=compare({state:{activeDriverId:'owner',manualMilesByDay:{'2026-07-01':0,'2026-07-02':80},certifyStatus:{'2026-07-01':'Certified','2026-07-02':'Certified'},signatureByDay:{'2026-07-01':{signed:true,certifiedContent:{miles:0,form:{truck:'228'}}},'2026-07-02':{signed:true,certifiedContent:{miles:80,form:{truck:'228'}},needsRecertification:true}}},owner:{mileageImports:[{...row('IL',10),periodEnd:'2026-07-01'},{...row('IL',70),date:'2026-07-02',periodEnd:'2026-07-02'}]}});
  assert.equal(r.matchedDaysDifference,0);assert.equal(r.signedMatchedDays.length,1);assert.equal(r.signedMatchedDifference,10);
});
