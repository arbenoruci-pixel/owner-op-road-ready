import test from 'node:test';
import assert from 'node:assert/strict';
import {mileageSourceDays,projectMileageDays,quarterMileageAdjustmentTotals,readMileageCorrections,saveMileageCorrection} from './officerMileage.js';

const date='2026-07-14', scope={accountId:'owner',driverId:'driver',truck:'7',quarter:'2026-Q3'};
function fixture(){
  function table(pk){
    const rows=new Map();
    return {rows,get:async id=>rows.get(id),add:async r=>{if(rows.has(r[pk]))throw Error('Duplicate');rows.set(r[pk],r);},
      where:key=>({startsWith:prefix=>({toArray:async()=>[...rows.values()].filter(r=>r[key].startsWith(prefix))})})};
  }
  const db={document_links_local:table('local_id'),documents_local:table('local_id'),document_blobs:table('local_blob_id'),transaction:async(...args)=>args.at(-1)()};
  return {db,account:()=>scope.accountId,notify(){}};
}
const snapshot=(overrides={})=>({date,gatewayMiles:200,recordedMiles:120,fingerprint:'source-A',...overrides});
const save=(deps,options={})=>saveMileageCorrection({scope,date,target:'driver',action:'adjust',reason:'Trip detail shows personal distance.',reference:'Driver trip 4',evidenceConfirmed:true,
  expectedId:'',fingerprint:'source-A',file:new File(['driver=O; miles=120.5'],'trip.txt'),revisedMiles:'120.5',currentDay:async()=>snapshot(),...options},deps);

test('source-backed adjustments raise/lower only the audit view and retain superseded and reopened entries',async()=>{
  const deps=fixture(), days={[date]:snapshot()};
  const first=await save(deps);
  let reviewed=projectMileageDays(days,await readMileageCorrections(scope,deps));
  assert.equal(reviewed[date].driverMiles,120.5);assert.equal(reviewed[date].recordedMiles,120);assert.equal(reviewed[date].vehicleMiles,200);
  assert.equal(reviewed[date].difference,79.5);
  const second=await save(deps,{expectedId:first.id,revisedMiles:'119.875',file:new File(['119.875'],'driver.csv')});
  assert.equal(second.beforeMiles,120.5);assert.equal(second.originalMiles,120);assert.equal(second.previousId,first.id);
  await save(deps,{target:'vehicle',revisedMiles:'199.125',file:new File(['truck=7 miles=199.125'],'truck.csv')});
  reviewed=projectMileageDays(days,await readMileageCorrections(scope,deps));
  assert.equal(reviewed[date].difference,79.25);
  assert.deepEqual(quarterMileageAdjustmentTotals(reviewed),{driver:{count:1,adjustment:-0.125},vehicle:{count:1,adjustment:-0.875}});
  await save(deps,{action:'reopen',expectedId:second.id,reason:'Recheck date boundary.'});
  const history=await readMileageCorrections(scope,deps);
  assert.equal(history.length,4);assert.ok(history.some(r=>r.sourceSha256?.length===64));
  const reopened=projectMileageDays(days,history)[date];
  assert.equal(reopened.driverStatus,'reopened');assert.equal(reopened.driverMiles,120);assert.equal(reopened.vehicleStatus,'active');
});
test('stale edits, wrong scope, missing evidence and fabricated dates cannot produce a reviewed number',async()=>{
  const deps=fixture();
  await assert.rejects(save(deps,{file:null}),/original/);
  await assert.rejects(save(deps,{evidenceConfirmed:false}),/Confirm/);
  await assert.rejects(save(deps,{revisedMiles:''}),/miles/);
  await assert.rejects(save(deps,{revisedMiles:'-2'}),/miles/);
  await assert.rejects(save(deps,{date:'2026-10-01'}),/quarter/);
  await assert.rejects(save(deps,{currentDay:async()=>snapshot({driverDisputed:true})}),/conflicting/);
  await assert.rejects(save(deps,{currentDay:async()=>snapshot({recordedMiles:null})}),/missing/);
  await assert.rejects(save(deps,{scope:{...scope,accountId:'someone'}}),/account/);
  let reads=0;
  await assert.rejects(save(deps,{currentDay:async()=>snapshot({fingerprint:reads++ ? 'later' : 'source-A'})}),/sources changed/);
  const previous=await save(deps);
  await assert.rejects(save(deps),/Another review/);
  let records=await readMileageCorrections(scope,deps);
  assert.equal(projectMileageDays({[date]:snapshot({fingerprint:'v2'})},records)[date].driverStatus,'stale');
  assert.deepEqual(await readMileageCorrections({...scope,driverId:'different'},deps),[]);
  assert.deepEqual(await readMileageCorrections({...scope,quarter:'2026-Q4'},deps),[]);
  deps.db.document_blobs.rows.clear();
  records=await readMileageCorrections(scope,deps);
  assert.equal(projectMileageDays({[date]:snapshot()},records)[date].driverMiles,120);
  assert.equal(projectMileageDays({[date]:snapshot()},records)[date].driverStatus,'stale');
  await save(deps,{action:'reopen',expectedId:previous.id});
});
test('a personal reported change cannot change the signed team subtotal or supply a missing teammate',async()=>{
  const deps=fixture();await save(deps);
  const records=await readMileageCorrections(scope,deps);
  for(const [team,diff] of [[{status:'verified',teamMiles:190,difference:10},10],[{status:'verified',teamMiles:190,difference:null},null],[{status:'review',teamMiles:null},null]]){
    const day=projectMileageDays({[date]:snapshot({team})},records)[date];
    assert.equal(day.driverMiles,120.5);assert.equal(day.difference,diff);
  }
});
test('fingerprint covers relevant source version, segment and co-driver evidence without invalidating unrelated dates',async()=>{
  const row={date,periodEnd:date,truck:'7',miles:12,state:'IL',sourceSha256:'abc'}, other={...row,date:'2026-07-16',periodEnd:'2026-07-16'};
  const report={key:scope.quarter,truck:'7',driverId:'driver',days:[{date,miles:11}],dailyComparison:[{date,recordedMiles:11,gatewayMiles:12}],
    gatewayRows:[row,other],conflicts:[],invalidRows:[]};
  const stamp=async(report,sourceKey='a')=>(await mileageSourceDays(report,[{date,status:'verified',sourceKey,teamMiles:12}]))[date].fingerprint;
  const initial=await stamp(report);
  assert.equal(await stamp({...report,gatewayRows:[{...other,miles:88},row]}),initial);
  assert.notEqual(await stamp({...report,gatewayRows:[{...row,sourceSha256:'def'},other]}),initial);
  assert.notEqual(await stamp(report,'b'),initial);
  assert.notEqual(await stamp({...report,invalidRows:[row]}),initial);
  const bad=await mileageSourceDays({...report,gatewayRows:[{...row,timezone:'America/Chicago'}],days:[{date,miles:11,timezone:'America/New_York'}]});
  assert.equal(projectMileageDays(bad,[])[date].difference,null);
  assert.equal(projectMileageDays({[date]:snapshot({driverDisputed:true})},[])[date].difference,null);
});
