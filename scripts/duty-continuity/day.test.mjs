import assert from 'node:assert/strict';
import test from 'node:test';
import {addConfirmedHistoricalGap, confirmedGapRange, gapDriver} from '../../source/src/core/compliance/historicalGap.js';
import {completedDayCoverage} from '../../source/src/core/compliance/recordedCoverage.js';
import {traceGeometry} from '../../source/src/modules/graph/graphGeometryV110.js';
import {createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';

const day='2026-06-18', previous='2026-06-17';
const now=new Date('2026-06-21T19:30:00Z');
const row=(id,status,startMin,endMin)=>({id,status,startMin,endMin,source:'live_status'});
const period=(startMin,endMin)=>({startMin,endMin});
const leading=period(0,225), trailing=period(1066,1440);
function fixture() {
  return {
    activeDay:day,activeDriverId:'test-a',homeTerminalTimeZone:'America/Chicago',
    eventsByDay:{[day]:[row('inspection','ON',225,241),row('travel','D',241,1036),row('rest','SB',1036,1066)]},
    currentStatus:'SB',signatureByDay:{},formByDay:{},routeLegsByDay:{},inspectionByDay:{},
  };
}
const confirm=(s,extra={})=>addConfirmedHistoricalGap(s,{
  day,driverId:gapDriver(s),block:trailing,range:trailing,status:'SB',...extra,
},now);
const geometryGaps=rows=>traceGeometry(rows,1440).discontinuities.filter(d=>d.type==='Gap')
  .map(d=>period(d.start,d.end));

test('the completed graph marks both uncovered edges and each interior hole',()=>{
  const s=fixture(),rows=s.eventsByDay[day],before=structuredClone(s);
  const review=completedDayCoverage(s,day);
  assert.deepEqual(review.gaps,[leading,trailing]);
  assert.deepEqual(geometryGaps(review.events),review.gaps);
  const {segments}=traceGeometry(review.events,1440);
  assert.equal(segments.reduce((total,{event})=>total+event.endMin-event.startMin,0),1440-review.missingMinutes);
  assert.equal(traceGeometry(rows).discontinuities.length,1,'the active graph does not shade future time');
  const discontinuous=[rows[0],rows[2]];
  assert.deepEqual(geometryGaps(discontinuous),[leading,period(241,1036),trailing]);
  assert.deepEqual(geometryGaps([]),[period(0,1440)]);
  assert.deepEqual(s,before);
});

test('only confirmed time inside the same driver’s still-open historical gap can be added',()=>{
  const s=fixture(),before=structuredClone(s);
  const midnight=period(1380,1440);
  assert.deepEqual(confirmedGapRange(trailing,'23:00','00:00'),midnight);
  assert.deepEqual(confirmedGapRange(leading,'00:00','03:45'),leading);
  for(const [start,end] of [['00:00','00:00'],['18:00','17:45'],['17:45','18:00'],['17:60','18:00'],['23:00','24:00'],['','23:08']]){
    assert.equal(confirmedGapRange(trailing,start,end),null);
  }
  for(const extra of [{driverId:'test-b'},{range:period(1065,1440)},{range:period(1350,1349)},
    {range:period(1350.5,1440)},{block:period(1065,1440)},{status:''},{status:'UNKNOWN'},{day:'2026-06-21'},{day:'2026-06-22'}]){
    assert.strictEqual(confirm(s,extra),s);
  }
  const confirmed=confirm(s,{range:midnight,status:'OFF'});
  assert.deepEqual(completedDayCoverage(confirmed,day).gaps,[leading,period(1066,1380)]);
  assert.equal(confirmed.eventsByDay[day].at(-1).status,'OFF');
  assert.equal(confirmed.eventsByDay[day].at(-1).recordedAt,now.getTime());
  for(const row of s.eventsByDay[day]) assert.ok(confirmed.eventsByDay[day].includes(row));
  assert.strictEqual(confirmed.formByDay,s.formByDay);
  assert.strictEqual(confirmed.signatureByDay,s.signatureByDay);
  assert.strictEqual(confirm(confirmed),confirmed,'open form from before the partial correction cannot overwrite it');
  assert.deepEqual(s,before);
  for(const bad of [row('overlap','ON',230,234),row('invalid','D',1450,1460)]){
    const other={...s,eventsByDay:{[day]:[...s.eventsByDay[day],bad]}};
    assert.strictEqual(confirm(other),other);
  }
});

test('verified prior signed midnight continuation is displayed once and never offered as missing',()=>{
  const s=fixture();
  s.eventsByDay[previous]=[row('prior-rest','SB',0,1440)];
  s.signatureByDay[previous]=createCertificationRecord(s,previous,{driverName:'Fixture',now:now.getTime()});
  const review=completedDayCoverage(s,day);
  assert.deepEqual(review.gaps,[trailing]);
  assert.deepEqual(geometryGaps(review.events),[trailing]);
  assert.equal(review.events[0].source,'known_midnight_carry');
  assert.equal(review.events[0].status,'SB');
  assert.equal(s.eventsByDay[day][0].startMin,225);
  assert.strictEqual(confirm(s,{block:leading,range:leading}),s);
});
