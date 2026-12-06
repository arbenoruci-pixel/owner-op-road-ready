import test from 'node:test';
import assert from 'node:assert/strict';
import {applyAccountZone, chooseDriverZone, preferredZone, resolveDriverZone} from '../../source/src/core/time/driverZone.js';
import {getHomeTerminalTimeZone} from '../../source/src/core/time/homeTerminalTime.js';
import {switchTeamDriver} from '../../source/src/core/team/teamLogbook.js';
import {createCertificationRecord, certificationStatusV1032} from '../../source/src/modules/logbook/certificationV110.js';
import {logbookClock} from '../../source/src/modules/logbook/eventEditingV110.js';

const eastern = 'America/New_York', central = 'America/Chicago';
const day = '2026-12-05', prior = '2026-12-04';
const evening = new Date('2026-12-06T02:25:00Z');
const tomorrow = new Date('2026-12-06T14:00:00Z');
const reload = state => JSON.parse(JSON.stringify(state));

function legacyBook(endMin = 833) {
  const state = {
    activeDay:day, activeDriverId:'a', currentStatus:'OFF',
    teamDrivers:[{id:'a', name:'Driver A'}, {id:'b', name:'Driver B'}],
    driverProfile:{name:'Driver A'}, driver:{truck:'99'},
    homeTerminalTimeZone:eastern, settings:{homeTerminalTimeZone:eastern},
    formByDay:{[prior]:{driver:'Driver A', truck:'99'}},
    eventsByDay:{
      [prior]:[{id:'signed', status:'OFF', startMin:0, endMin:1440}],
      [day]:[{id:'current', status:'OFF', startMin:0, endMin, source:'live_status'}],
    },
    signatureByDay:{}, certifyStatus:{[prior]:'Certified', [day]:'Active day / Not certified yet'},
  };
  state.signatureByDay[prior] = createCertificationRecord(state, prior, {
    now:evening.getTime(), driverName:'Driver A', signatureDataUrl:'synthetic',
  });
  return state;
}

function checkZone(state, effective, preferred = effective) {
  assert.equal(getHomeTerminalTimeZone(state), effective);
  assert.equal(preferredZone(state), preferred);
}

const account = {
  user_id:'owner', home_timezone:central,
  profile:{terminalZoneRequest:{version:1, driverId:'a', from:eastern, to:central}},
};

test('only a matching owner, driver and explicit transition can adopt the account zone on a legacy phone', () => {
  const state = legacyBook(), before = structuredClone(state);
  const requested = applyAccountZone(state, account, 'owner', evening);
  checkZone(requested, central);
  assert.deepEqual(requested.signatureByDay, before.signatureByDay);
  assert.deepEqual(requested.eventsByDay, before.eventsByDay);
  for (const uid of ['', 'other-owner']) {
    assert.deepEqual(applyAccountZone(state, account, uid, evening), before);
  }
  const other = switchTeamDriver(state, 'b', day);
  assert.deepEqual(applyAccountZone(other, account, 'owner', evening), other);
  const request = account.profile.terminalZoneRequest;
  for (const invalid of [
    {...account, profile:{}},
    {...account, home_timezone:'America/Denver'},
    {...account, profile:{terminalZoneRequest:{...request, version:2}}},
    {...account, profile:{terminalZoneRequest:{...request, from:'America/Denver'}}},
  ]) {
    assert.deepEqual(applyAccountZone(state, invalid, 'owner', evening), before);
  }
  assert.deepEqual(state, before);
});

test('a pending account change respects a local cancellation or manual choice after reload and refetch', () => {
  const pending = applyAccountZone(legacyBook(1285), account, 'owner', evening);
  checkZone(pending, eastern, central);
  const cancelled = chooseDriverZone(pending, eastern, evening);
  const manual = chooseDriverZone(legacyBook(), 'America/Denver', evening);
  for (const [state, expected] of [[cancelled, eastern], [manual, 'America/Denver']]) {
    const restored = resolveDriverZone(reload(state), tomorrow);
    const request = {...account.profile.terminalZoneRequest, from:expected};
    const refetched = applyAccountZone(restored, {...account, profile:{terminalZoneRequest:request}}, 'owner', tomorrow);
    checkZone(refetched, expected);
    assert.deepEqual(refetched, restored);
  }
});

test('a closed 13:53 OFF entry allows Chicago at 20:25 without converting entries or changing the certified NY day', () => {
  const original = legacyBook(), before = structuredClone(original);
  const changed = chooseDriverZone(original, central, evening);
  checkZone(changed, central);
  assert.equal(changed.settings.homeTerminalTimeZone, central);
  assert.equal(logbookClock(changed, evening).minute, 20 * 60 + 25);
  assert.equal(logbookClock(changed, evening).day, day);
  const restored = resolveDriverZone(reload(changed), evening);
  checkZone(restored, central);
  assert.deepEqual(restored.eventsByDay, before.eventsByDay);
  assert.deepEqual(restored.signatureByDay, before.signatureByDay);
  assert.deepEqual(restored.certifyStatus, before.certifyStatus);
  assert.equal(restored.signatureByDay[prior].certifiedContent.homeTimezone, eastern);
  const status = certificationStatusV1032(restored, prior);
  assert.equal(status.status, 'Certified');
  assert.equal(status.currentFingerprint, before.signatureByDay[prior].certifiedFingerprint);
  assert.deepEqual(original, before);
});

test('manual and GPS driving defer a change even if the last saved minute precedes both clocks', () => {
  for (const gps of [false, true]) {
    const state = legacyBook();
    state.currentStatus = 'D';
    state.eventsByDay[day] = [{id:'drive', status:'D', startMin:812, endMin:833, source:gps?'gps_drive':'live_status'}];
    if (gps) state.gpsTrip = {status:'active', eventId:'drive', driverId:'a'};
    else state.manualDrivingSession = {active:true, status:'D', eventId:'drive', driverId:'a', startDay:day};
    const before = structuredClone(state);
    const pending = chooseDriverZone(state, central, evening);
    checkZone(pending, eastern, central);
    checkZone(resolveDriverZone(reload(pending), tomorrow), eastern, central);
    assert.deepEqual(pending.eventsByDay, before.eventsByDay);
    assert.deepEqual(pending.manualDrivingSession, before.manualDrivingSession);
    assert.deepEqual(pending.gpsTrip, before.gpsTrip);
    assert.deepEqual(state, before);
    const cancelled = chooseDriverZone(pending, eastern, evening);
    checkZone(cancelled, eastern);
    checkZone(resolveDriverZone(reload(cancelled), tomorrow), eastern);
  }
});

test('an owned non-driving status defers a clock change even when its stored end is earlier than both clocks', () => {
  for (const status of ['OFF', 'SB', 'ON']) {
    const state = legacyBook();
    state.currentStatus = status;
    state.eventsByDay[day][0].status = status;
    state.liveNonDrivingDuty = {eventId:'current', driverId:'a', day, status};
    const before = structuredClone(state);
    const pending = chooseDriverZone(state, central, evening);
    checkZone(pending, eastern, central);
    assert.deepEqual(pending.liveNonDrivingDuty, before.liveNonDrivingDuty);
    assert.deepEqual(pending.eventsByDay, before.eventsByDay);
    assert.deepEqual(state, before);
  }
});

test('a saved endpoint one minute beyond Chicago now defers to the next clean log day and survives reload', () => {
  const state = legacyBook(20 * 60 + 26);
  const pending = chooseDriverZone(state, central, evening);
  checkZone(pending, eastern, central);
  checkZone(resolveDriverZone(reload(pending), new Date('2026-12-06T04:00:00Z')), eastern, central);
  const resolved = resolveDriverZone(reload(pending), tomorrow);
  checkZone(resolved, central);
  assert.deepEqual(resolved.eventsByDay, state.eventsByDay);
  assert.deepEqual(resolved.signatureByDay, state.signatureByDay);
  checkZone(resolveDriverZone(reload(resolved), tomorrow), central);
});

test('different calendar dates at 00:25 Eastern and 23:25 Central defer the change in either direction', () => {
  const at = new Date('2026-12-06T05:25:00Z');
  for (const [from, to] of [[eastern, central], [central, eastern]]) {
    const state = legacyBook();
    state.homeTerminalTimeZone = state.settings.homeTerminalTimeZone = from;
    const pending = chooseDriverZone(state, to, at);
    checkZone(pending, from, to);
    checkZone(resolveDriverZone(reload(pending), at), from, to);
    const cancelled = chooseDriverZone(pending, from, at);
    checkZone(resolveDriverZone(reload(cancelled), tomorrow), from);
    assert.deepEqual(cancelled.eventsByDay, state.eventsByDay);
    assert.deepEqual(cancelled.signatureByDay, state.signatureByDay);
  }
});

test('Chicago rolls at 05:00 UTC in summer and 06:00 UTC in winter', () => {
  const state = chooseDriverZone(legacyBook(), central, evening);
  for (const [instant, date, minute] of [
    ['2026-07-06T04:59:00Z', '2026-07-05', 1439],
    ['2026-07-06T05:00:00Z', '2026-07-06', 0],
    ['2026-12-06T05:59:00Z', '2026-12-05', 1439],
    ['2026-12-06T06:00:00Z', '2026-12-06', 0],
  ]) {
    const clock = logbookClock(state, new Date(instant));
    assert.deepEqual([clock.day, clock.minute], [date, minute], instant);
  }
});

test('each driver keeps a separate selection across a real team switch and reload', () => {
  const first = chooseDriverZone(legacyBook(), central, evening);
  const other = resolveDriverZone(switchTeamDriver(first, 'b', day), evening);
  assert.equal(other.activeDriverId, 'b');
  checkZone(other, eastern);
  const second = chooseDriverZone(other, 'America/Denver', evening);
  checkZone(second, 'America/Denver');
  const back = resolveDriverZone(switchTeamDriver(reload(second), 'a', day), evening);
  assert.equal(back.activeDriverId, 'a');
  checkZone(back, central);
  assert.deepEqual(back.signatureByDay, first.signatureByDay);
  assert.deepEqual(back.eventsByDay, first.eventsByDay);
  const again = resolveDriverZone(switchTeamDriver(reload(back), 'b', day), evening);
  checkZone(again, 'America/Denver');
});

test('an invalid IANA zone cannot replace an effective or pending choice', () => {
  const original = legacyBook(1285);
  for (const state of [original, chooseDriverZone(original, central, evening)]) {
    const before = structuredClone(state);
    for (const invalid of ['', 'Invalid/Zone']) {
      assert.deepEqual(chooseDriverZone(state, invalid, evening), before);
    }
    assert.deepEqual(state, before);
  }
});
