import assert from 'node:assert/strict';
import test from 'node:test';
import {openDutyReview,parseDutyReviewFragment} from '../../source/src/app/reviewLink.js';

const day='2026-10-01';
const now=new Date('2026-10-05T03:30:00Z'); // Sunday, October 4 at the home terminal.
function fixture() {
  const row={id:'trip-1',status:'D',startMin:500,endMin:780,source:'manual'};
  return {
    view:'home',activeDay:'2026-10-04',activeDriverId:'driver_a',sheet:null,selectMode:false,
    teamDrivers:[{id:'driver_a',name:'Test Driver A'},{id:'driver_b',name:'Test Driver B'}],
    homeTerminalTimeZone:'America/New_York',driverProfile:{name:'Test Driver A'},
    eventsByDay:{[day]:[row],'2026-10-02':[],'2026-10-05':[{...row,id:'future'}]},
    signatureByDay:{[day]:{signed:true,certifiedContent:{day,events:[{...row}]}}},
    certifyStatus:{[day]:'Certified'},routeLegsByDay:{[day]:[{id:'leg-1'}]},
    logbookEditHistoryByDay:{[day]:[{targetId:'trip-1'}]},
    liveNonDrivingDuty:null,manualDrivingSession:null,
    teamLogbooksByDriverId:{driver_b:{eventsByDay:{'2026-10-03':[row]}}}
  };
}
test('a calendar-valid review link opens the recorded day of the active driver without changing any logs',()=>{
  const state=fixture(), original=structuredClone(state);
  const target=parseDutyReviewFragment('#review-log='+day);
  assert.equal(target,day);
  const opened=openDutyReview(state,target,now);
  assert.equal(opened.view,'day');
  assert.equal(opened.activeDriverId,'driver_a');
  assert.equal(opened.activeDay,day);
  assert.equal(opened.roadGuardTabRequest.tab,'log');
  assert.equal(opened.roadGuardTabRequest.source,'open-day');
  for(const field of ['eventsByDay','signatureByDay','certifyStatus','routeLegsByDay','logbookEditHistoryByDay','teamLogbooksByDriverId','manualDrivingSession','liveNonDrivingDuty']) {
    assert.equal(opened[field],state[field],field);
  }
  assert.deepEqual(state,original);
});

test('invalid, unrecorded, foreign-only and future terminal dates cannot open or create a day',()=>{
  const state=fixture();
  for (const hash of ['','#review-log=','%23review-log=2026-10-01','#review-log=2026-02-29','#review-log=2026-02-30','#review-log=2026-13-01','#else=2026-10-01']) {
    assert.equal(parseDutyReviewFragment(hash),null,hash);
  }
  for (const requested of ['2026-02-30','2026-09-30','2026-10-02','2026-10-03','2026-10-05']) {
    assert.equal(openDutyReview(state,requested,now),state,requested);
  }
  const other={...state,activeDriverId:'driver_b'};
  assert.equal(openDutyReview(other,day,now),other,'same date on a different active logbook');
  assert.equal(openDutyReview(other,'gaps',now),other,'bulk link must not operate in a co-driver book');
  for (const busy of [{...state,sheet:{type:'edit'}},{...state,selectMode:true}]) {
    assert.equal(openDutyReview(busy,day,now),busy);
  }
});
