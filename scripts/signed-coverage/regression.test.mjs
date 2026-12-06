import assert from 'node:assert/strict';
import {register} from 'node:module';
import test, {mock} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture, day, at} from '../recorded-coverage/fixture.mjs';
import {buildDotOfficerCheck} from '../../source/src/core/dot/dotOfficerCheckEngine.js';
import {officerSignedFingerprint, runOfficerSimulation, signedDayAuditFindings} from '../../source/src/modules/smart-import/officerSimulation.js';

register(new URL('../test-jsx-loader.mjs', import.meta.url));
mock.timers.enable({apis:['Date'], now:at});
const {default:DayLog} = await import('../../source/src/modules/logbook/DayLogScreen.jsx');

function renderDay(state, signedReviewRequest) {
  return renderToStaticMarkup(React.createElement(DayLog, {
    state, signedReviewRequest, events:state.eventsByDay[day], liveCurrent:{status:'ON'},
  }));
}
function dailyCheck(state) {
  const findings = signedDayAuditFindings(state, day, at);
  const check = buildDotOfficerCheck(state, day, findings);
  const section = check.sections.find(item => item.id === 'coverage');
  const html = renderDay(state);
  const summary = html.match(/<button class="logcheck-summary">[\s\S]*?<\/button>/)?.[0];
  assert.ok(summary);
  return {check, section, summary};
}

test('a complete current log still shows the exact signed interval in Log Check and DOT Check', () => {
  const state = fixture();
  state.eventsByDay[day].at(-1).endMin = 1440;
  const before = structuredClone(state);
  const quarter = runOfficerSimulation({state, driverId:'driver_primary', truck:'TEST', quarter:'2026-Q4', asOf:at});
  const record = quarter.findings.find(item => item.code === 'records' && item.date === day);
  const {check, section, summary} = dailyCheck(state);
  assert.match(summary, /Unrecorded time in signed log: 23:03–24:00 \(57 min\)/);
  assert.doesNotMatch(summary, /No reviews|>OK</);
  assert.equal(section.status, 'Review');
  assert.equal(section.count, 1);
  assert.equal(section.issues[0].detail, record.detail);
  assert.equal(section.issues[0].fixAction, 'SHOW_SIGNED_RECORD');
  assert.equal(section.issues[0].id, record.id);
  assert.equal(check.coverageGroup, null);
  assert.equal(check.issues.some(issue => issue.fixAction === 'SHOW_SIGNED_HOS_RANGE'), false);
  const html = renderDay(state, {day, findingId:record.id});
  const comparison = html.match(/<section[^>]*aria-label="Signed record comparison"[\s\S]*?<\/section>/)?.[0];
  assert.match(comparison, /Signed log · 2026-11-06/);
  assert.ok(comparison.includes(record.detail));
  assert.match(comparison, /Current log[\s\S]*No gaps in the displayed timeline/);
  assert.doesNotMatch(comparison, /Fix Wizard|Insert|Edit|Sign day/);
  assert.doesNotMatch(renderDay(state, {day, findingId:'another-driver'}), /Signed record comparison/);
  assert.doesNotMatch(renderDay(state, {day:'2026-11-07', findingId:record.id}), /Signed record comparison/);
  assert.deepEqual(state, before);
});

test('the same current and signed gap keeps one current repair action and one warning', () => {
  const state = fixture(), before = structuredClone(state);
  const {section, summary} = dailyCheck(state);
  assert.equal((summary.match(/23:03–24:00/g) || []).length, 1);
  assert.match(summary, /Signed and current logs/);
  assert.equal(section.count, 1);
  assert.equal(section.issues[0].fixAction, 'OPEN_COVERAGE_WIZARD');
  assert.match(section.issues[0].detail, /Also missing in signed log: 23:03–24:00/);
  assert.equal(section.issues[0].missingBlocks[0].durationMin, 57);
  assert.deepEqual(state, before);
});

test('only new signed intervals receive an extra comparison when the current log shares one gap', () => {
  const state = fixture();
  const signature = state.signatureByDay[day];
  signature.certifiedContent.events[0].endMin -= 1;
  signature.certifiedFingerprint = officerSignedFingerprint(signature.certifiedContent);
  const before = structuredClone(state);
  const {section, summary} = dailyCheck(state);
  assert.equal((summary.match(/23:03–24:00/g) || []).length, 1);
  assert.equal((summary.match(/07:00–07:01/g) || []).length, 1);
  assert.equal(section.count, 2);
  const signed = section.issues.find(issue => issue.fixAction === 'SHOW_SIGNED_RECORD');
  assert.match(signed.detail, /07:00–07:01 \(1 min\)/);
  assert.doesNotMatch(signed.detail, /23:03–24:00/);
  assert.equal(section.issues.filter(issue => issue.fixAction === 'OPEN_COVERAGE_WIZARD').length, 1);
  assert.deepEqual(state, before);
});

test('a failed signature check stays a review without inventing a missing time or an edit action', () => {
  const state = fixture();
  state.eventsByDay[day].at(-1).endMin = 1440;
  state.signatureByDay[day].certifiedFingerprint = 'invalid';
  const before = structuredClone(state);
  const {section, summary} = dailyCheck(state);
  assert.match(summary, /signed event snapshot could not be verified/);
  assert.doesNotMatch(summary, /23:03|No reviews|>OK</);
  assert.equal(section.count, 1);
  assert.equal(section.issues[0].fixAction, 'SHOW_SIGNED_RECORD');
  assert.equal(section.issues[0].severity, 'review');
  assert.deepEqual(state, before);
});
