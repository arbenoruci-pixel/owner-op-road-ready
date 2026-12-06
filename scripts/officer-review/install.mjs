import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

function patch(file,before,after) {
  const src=fs.readFileSync(file,'utf8');
  if (src.includes(after)) return;
  assert.equal(src.split(before).length,2,'Officer review anchor changed in '+file+': '+before.slice(0,80));
  fs.writeFileSync(file,src.replace(before,()=>after));
}

const routes='source/src/core/routes/shipmentCarryover.js';
const dot='source/src/core/dot/dotOfficerCheckEngine.js';
const screen='source/src/modules/logbook/DayLogScreen.jsx';
const log='source/src/modules/logbook/LogCheckPanel.jsx';
const lockFile='module-locks.v1.json';
const locks=JSON.parse(fs.readFileSync(lockFile,'utf8'));
const screenHash=()=>createHash('sha256').update(fs.readFileSync(screen)).digest('hex');
const before='7457af3adab52234628120973220b56eb495df21020f12e75e9449a454932e83';
const after='3aa1004181859a6847e17524af2917c9b0548e4d936c22d9c205ac3c9a8d082d';
assert.ok([before,after].includes(locks.files[screen]),'Unexpected daily screen lock');
assert.ok([locks.files[screen],after].includes(screenHash()),'Unexpected daily screen source');
patch(routes,
  'function routeStatusForLogDay(leg, day, state) {\n  const window = routeHistoryWindow(leg, routeHistoryIndex(state));',
  'function routeStatusForLogDay(leg, day, state, history = routeHistoryIndex(state)) {\n  const window = routeHistoryWindow(leg, history);');
patch(dot,'import { analyzeLinkedHos, violationRangesForDay }',
  "import {routeHistoryIndex, routeStatusForLogDay} from '../routes/shipmentCarryover.js';\n"+
  "import {additionalSignedWindowRanges} from '../../modules/smart-import/officerSimulation.js';\n"+
  'import { analyzeLinkedHos, violationRangesForDay }');
patch(dot,
  "  const openCarry = legs.filter(leg => leg.status !== 'delivered' && leg.status !== 'cancelled' && String(leg.pickupDay || leg.day || '') < String(day || ''));",
  `  const previousLegs = legs.filter(leg => (leg.pickupDay || leg.day) && (leg.pickupDay || leg.day) < day);
  if (!previousLegs.length) return issues;
  const history = routeHistoryIndex(state);
  const openCarry = previousLegs.filter(leg => routeStatusForLogDay(leg, day, state, history) === 'In transit');`);
patch(dot,'function buildHosIssues(state, day, events) {','function buildHosIssues(state, day, events, signedFindings) {');
patch(dot,'  const hosWarnings = (result.warnings || [])',
  `  for (const range of additionalSignedWindowRanges(signedFindings,ranges,events)) {
    issues.push(makeIssue('hos', {
      id:'signed_'+range.type+'_'+range.startMin, severity:'review', title:range.text, detail:range.detail,
      eventId:range.eventId, startMin:range.startMin, endMin:range.endMin,
      fixAction:'SHOW_SIGNED_HOS_RANGE', actionLabel:'Review',
    }));
  }

  const hosWarnings = (result.warnings || [])`);
patch(dot,'export function buildDotOfficerCheck(state, day) {','export function buildDotOfficerCheck(state, day, signedFindings = []) {');
patch(dot,"'HOS review', buildHosIssues(state, day, events)","'HOS review', buildHosIssues(state, day, events, signedFindings)");

patch(screen,"import LogCheckPanel from './LogCheckPanel.jsx';",
  "import LogCheckPanel from './LogCheckPanel.jsx';\nimport {signedDayWindowFindings} from '../smart-import/officerSimulation.js';");
patch(screen,'  const liveMinuteV1036 = clockV110.minute;',
  `  const signedFindings = useMemo(() => signedDayWindowFindings(state,state.activeDay,clockV110.at),
    [state.activeDay,state.activeDriverId,state.teamDrivers,state.driver?.name,state.driverProfile?.name,
      state.homeTerminalTimeZone,state.eventsByDay,state.signatureByDay,state.certifyStatus,state.formByDay,clockV110.day]);
  const liveMinuteV1036 = clockV110.minute;`);
patch(screen,'<LogCheckPanel events={displayEvents}', '<LogCheckPanel signedFindings={signedFindings} events={displayEvents}');
patch(screen,'<SignaturePanel state={state}', '<SignaturePanel signedFindings={signedFindings} state={state}');
patch(screen,'function SignaturePanel({ state, onSaveSignature','function SignaturePanel({ state, signedFindings, onSaveSignature');
patch(screen,'<SignGuardPanel state={state}', '<SignGuardPanel signedFindings={signedFindings} state={state}');
patch(screen,'function SignGuardPanel({ state, day, onQuickFix','function SignGuardPanel({ state, day, signedFindings, onQuickFix');
patch(screen,'  const officer = buildDotOfficerCheck(state, day);','  const officer = buildDotOfficerCheck(state, day, signedFindings);');
patch(screen,"    const action = issue.fixAction || '';",
  `    const action = issue.fixAction || '';
    if (action === 'SHOW_SIGNED_HOS_RANGE') {
      setActiveTab('log');
      if (issue.eventId) onSelect?.(issue.eventId);
      window.alert?.(issue.detail);
      return;
    }`);
patch(screen,"    if (type === 'missingLocation' && target.day) {",
  `    if (target.signedEvidence) {
      setActiveTab('log');
      if (target.eventId) onSelect?.(target.eventId);
      window.alert?.(target.detail);
      return;
    }
    if (type === 'missingLocation' && target.day) {`);

patch(log,'import { analyzeLinkedHos }',"import {additionalSignedWindowRanges} from '../smart-import/officerSimulation.js';\nimport { analyzeLinkedHos }");
patch(log,'function HosCheck({ events, state, onIssueAction })','function HosCheck({ events, state, signedFindings = [], onIssueAction })');
patch(log,'  if (warning?.locationTarget)', '  if (warning?.signedEvidence) return warning;\n  if (warning?.locationTarget)');
patch(log,'    ...locationWarnings(state,clock),',
  "    ...additionalSignedWindowRanges(signedFindings,result.violationRanges || [],state.eventsByDay?.[state.activeDay] || []).map(range=>({...range,severity:'medium'})),\n    ...locationWarnings(state,clock),");
assert.equal(screenHash(),after,'Reviewed daily screen transformation changed');
locks.files[screen]=after;
fs.writeFileSync(lockFile,JSON.stringify(locks,null,2)+'\n');
