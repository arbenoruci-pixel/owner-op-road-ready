import test from 'node:test';
import assert from 'node:assert/strict';
import {repairLogIntegrityV1051} from '../../source/src/modules/logbook/logIntegrityV1051.js';
import {preserveRecordedDays} from '../../source/src/modules/logbook/public-api.js';
import {advanceOpenDuty} from '../../source/src/core/timeline/openDutyContinuity.js';
import {openDutyEventId} from '../../source/src/core/timeline/liveDutyOwnership.js';

const prior = '2026-12-04', day = '2026-12-05', tomorrow = '2026-12-06';
const id = 'live_duty_live_1796389200000_' + day, driverId = 'test-driver';
function fixture(source = 'live_status') {
  const row = {id, startMin:0, endMin:31, status:'OFF', source, city:'Chicago', state:'IL', note:'Off Duty'};
  return {activeDriverId:driverId, currentStatus:'OFF', homeTerminalTimeZone:'America/Chicago',
    eventsByDay:{[prior]:[{...row, id:'prior-off', endMin:1440}], [day]:[row]},
    liveNonDrivingDuty:{day, eventId:id, status:'OFF', driverId}};
}
function reload(book) {
  const saved = JSON.parse(JSON.stringify(book));
  const advanced = advanceOpenDuty(saved, {today:day, minute:833});
  const proposal = repairLogIntegrityV1051(structuredClone(advanced));
  return preserveRecordedDays(advanced, proposal, day);
}

for (const source of ['live_status', 'live_duty_continuation']) {
  test(source + ' OFF at midnight keeps running after a 1:53 PM reload', () => {
    const original = fixture(source);
    const restored = reload(reload(original));
    assert.deepEqual(restored.eventsByDay[day], [{...original.eventsByDay[day][0], endMin:833}]);
    assert.equal(openDutyEventId(restored, day), id);
    const next = advanceOpenDuty(restored, {today:tomorrow, minute:45});
    assert.deepEqual(next.eventsByDay[prior], original.eventsByDay[prior]);
    assert.deepEqual(next.eventsByDay[day], [{...original.eventsByDay[day][0], endMin:1440}]);
    assert.equal(next.eventsByDay[tomorrow].length, 1);
    assert.equal(next.eventsByDay[tomorrow][0].crossMidnightFromEventId, id);
    assert.equal(next.eventsByDay[tomorrow][0].endMin, 45);
    assert.equal(original.eventsByDay[day][0].endMin, 31);
  });
}

test('a legacy live_duty_live_ cursor does not reopen an explicit 1:53 PM end', () => {
  const book = fixture('live_duty_continuation');
  delete book.liveNonDrivingDuty.driverId;
  Object.assign(book.eventsByDay[day][0], {endMin:833, paperLogEndV110315:true});
  const restored = reload(book);
  assert.equal(openDutyEventId(restored, day), null);
  assert.equal(restored.eventsByDay[day][0].paperLogEndV110315, true);
  assert.equal(restored.eventsByDay[day][0].endMin, 833);
  assert.equal(advanceOpenDuty(restored, {today:tomorrow, minute:45}), restored);
});

test('a bare OFF or wrong driver still cannot establish an open session', () => {
  for (const marker of [null, {...fixture().liveNonDrivingDuty, driverId:'another-driver'}]) {
    const book = fixture();
    book.liveNonDrivingDuty = marker;
    book.eventsByDay[day][0].endMin = 833;
    const restored = reload(book);
    assert.equal(restored.eventsByDay[day][0].source, 'off_duty_midnight_continuation');
    assert.equal(openDutyEventId(restored, day), null);
    assert.equal(advanceOpenDuty(restored, {today:tomorrow, minute:45}), restored);
  }
});
