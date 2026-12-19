import test from 'node:test';
import assert from 'node:assert/strict';
import {driverItinerary} from '../../app/operator/driverItinerary.js';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';
import {companyTripStatus} from '../../app/operator/companyTripStatus.js';
import {isFiledPod,stopStillOpen} from '../../app/operator/stopGuide.js';
import {sealApprovalRequired,stopPresentation} from '../../app/operator/stopPresentation.js';
const now = Date.parse('2026-12-19T16:00:00Z');
const current={id:'now',status:'assigned',load_type:'FREIGHT',pickup_at:'2026-12-18T11:00:00-06:00',pickup_timezone:'America/Chicago'};
const old={...current,id:'old',status:'picked_up',actual_delivery_date:'2026-12-06',updated_at:'r1'};
const next={...current,id:'next',pickup_at:null,steps:[{kind:'pickup',schedule:'12/21/2026 0900 CT'}]};
const delivery={kind:'delivery',key:'drop',number:1};
test('old assignments stay visible for verification while a new card loads',()=>{
  const loads=[old,next,current];
  for (const reports of [{},{old:{revision:'stale',activity:now}}]){
    const q=driverItinerary(loads,reports,{now});
    assert.equal(q.current.id,'now');
    assert.deepEqual(q.review,[old]);assert.deepEqual(q.upcoming,[next]);
  }
  const q=driverItinerary(loads,{old:{revision:'r1',finished:true}},{now});
  assert.equal(q.current.id,'now');assert.deepEqual(q.review,[]);
  const partial=driverItinerary(loads,{old:{revision:'r1',finished:false,activity:now}},{now});
  assert.equal(partial.current.id,'old');
});
test('printed pickup day follows stop timezone, unknown times stay visible',()=>{
  const unknown={...next,id:'ambiguous',steps:[]};
  const at=t=>driverItinerary([unknown,next],{},{now:Date.parse(t)});
  assert.equal(at('2026-12-21T02:00Z').current,null);
  assert.equal(at('2026-12-21T06:00Z').current.id,'next');
  assert.deepEqual(at('2026-12-21T06:00Z').review,[unknown]);
});
test('a single rejected or local POD never closes a delivery on either screen',()=>{
  for(const item of [{rejected:true},{localOnly:true},{pending:true},{pendingSync:true},{is_current:false},{review_status:'CORRECTION_REVIEW'}]){
    const pod={id:'id',...item},stops=[{...delivery,pods:[pod]}],load={...current,final_pod_id:'id'};
    assert.equal(isFiledPod(pod),false);
    assert.equal(stopStillOpen(stops[0],stops,load.status),true);
    assert.equal(driverLoadProgress(load,stops).finished,false);
    assert.equal(companyTripStatus(load,stops).completed,false);
    assert.equal(companyTripStatus(load,stops).canRequestInvoice,false);
  }
  assert.equal(driverLoadProgress(current,[{...delivery,pods:[{id:'a',rejected:true},{id:'b',original:true}]}]).finished,true);
});
test('one copy per pickup reference including leading zeroes',()=>{
 const stop={kind:'pickup',key:'a',number:1,reference:'001, 110, 220, 330, 441',note:'PU 001 (1 piece). PU 441 (1).'};
 assert.deepEqual(stopPresentation({},stop,[stop]).references.map(r=>r.value),['001','110','220','330','441']);
 assert.deepEqual(stopPresentation({}, {...stop,note:'',reference:'Dock 3, west'},[stop]).references.map(r=>r.value),['Dock 3, west']);
});
test('seal alarm belongs to the correct delivery until unload',()=>{
 for (const note of ['Written consent for seal break.','Obtain written consent before seal break.','Get broker approval before breaking the seal.']){
   assert.ok(sealApprovalRequired({...delivery,note}));
   assert.equal(sealApprovalRequired({...delivery,note,kind:'pickup'}),false);
   assert.equal(sealApprovalRequired({...delivery,note,terminalProgress:{handledAt:'done'}}),false);
 }
 for (const note of ['Seal number required','Written consent for detention. Record seal.','No written approval required before seal break.'])
   assert.equal(sealApprovalRequired({...delivery,note}),false);
});
