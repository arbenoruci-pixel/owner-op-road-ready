import {readFileSync, writeFileSync} from 'node:fs';

const app = 'source/src/app/App.jsx';
const team = 'source/src/core/team/teamLogbook.js';
const editor = 'source/src/modules/logbook/eventEditingV110.js';
const safety = 'source/src/core/timeline/liveDrivingSafety.js';
const cloud = 'lib/owner-op-cloud/accountCoreV110455.js';
const handoff = 'lib/owner-op-cloud/logbookHandoffDays.js';

function replace(file, from, to) {
  const source = readFileSync(file, 'utf8');
  if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw Error('Expected one duty continuity anchor in ' + file + ': ' + from.slice(0, 100));
  }
  writeFileSync(file, source.replace(from, () => to));
}

const ownerPath = 'source/src/core/timeline/liveDutyOwnership.js';
writeFileSync(ownerPath, `import {getOpenDutyAnchor} from './openDutyContinuity.js';

export const activeDutyDriver = state => state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';

function tailId(state,day) {
  const anchor = getOpenDutyAnchor(state);
  return anchor && anchor.day === day && anchor.row === anchor.rows.at(-1) ? anchor.row.id : null;
}

// A transferred or edited pointer must meet the same evidentiary tests as a
// running session. The switch also requires that no subsequent status exists.
export function markerOwnsTail(marker, driverId, day, rows, status, books = {}) {
  if (!marker || marker.day !== day || !Array.isArray(rows)) return false;
  const state = {activeDriverId:driverId, currentStatus:status, eventsByDay:{[day]:rows},teamLogbooksByDriverId:books,
    liveNonDrivingDuty:marker,manualDrivingSession:{...marker,active:true,startDay:day}};
  return tailId(state,day) !== null;
}

export function openDutyEventId(state, day) {
  const signature = state.signatureByDay?.[day];
  if (signature?.signed || signature?.certifiedFingerprint || signature?.certifiedContent
      || ['Certified','Needs Recertification'].includes(state.certifyStatus?.[day])) return null;
  return tailId(state,day);
}
`);

replace(team,"  'manualDrivingSession',","  'manualDrivingSession',\n  'liveNonDrivingDuty',");
replace(team,'    manualDrivingSession:null,','    manualDrivingSession:null,\n    liveNonDrivingDuty:null,');
replace(team,"const PRIMARY_DRIVER_ID", "import {markerOwnsTail} from '../timeline/liveDutyOwnership.js';\n\nconst PRIMARY_DRIVER_ID");
replace(team,'export function snapshotDriverLogbook(state = {}) {','export function snapshotDriverLogbook(state = {}, ownerId = state.activeDriverId || state.teamDrivers?.[0]?.id, books = state.teamLogbooksByDriverId) {');
replace(team,'  return snapshot;',`  const marker = snapshot.liveNonDrivingDuty;
  if (ownerId && marker) {
    snapshot.liveNonDrivingDuty = markerOwnsTail(marker, ownerId, marker.day, snapshot.eventsByDay?.[marker.day], snapshot.currentStatus,books)
      ? {...marker, driverId:ownerId} : null;
  }
  return snapshot;`);
replace(team,'...snapshotDriverLogbook(savedTarget),','...snapshotDriverLogbook(savedTarget, target.id, normalized.teamLogbooksByDriverId),');

replace(cloud, "export const FORMAT=", "import {markerOwnsTail} from '../../source/src/core/timeline/liveDutyOwnership.js';\n\nexport const FORMAT=");
replace(cloud, "'gpsTrip','manualDrivingSession','dutySafetyBackupByDay'", "'gpsTrip','manualDrivingSession','liveNonDrivingDuty','dutySafetyBackupByDay'");
replace(cloud,"if(valid(f)&&!daily.includes(f)&&!UI_FIELDS.has(f))out[key('book',id,f)]=v;",`if(valid(f)&&!daily.includes(f)&&!UI_FIELDS.has(f)){
    if (id === active && f === 'liveNonDrivingDuty' && v && !v.driverId) out[key('state',f)]=v;
    else out[key('book',id,f)]=v;
  }`);
replace(cloud,' for(const [k,value] of Object.entries(records)){',' for(const [k,value] of Object.entries(normalizeRecords(records))){');
replace(cloud,' }return out;\n}',` }
 // Earlier phones stored one global marker. Associate it only when its event
 // uniquely identifies a driver. A scoped value (including a recorded null)
 // takes precedence. Normalize both sides before three-way comparisons.
 const legacyKey = key('state','liveNonDrivingDuty');
 if (Object.hasOwn(out,legacyKey)) {
   const marker = out[legacyKey];
   delete out[legacyKey];
   if (marker?.eventId && ['SB','OFF','ON'].includes(marker.status)) {
     const owners = [];
     for (const [k,value] of Object.entries(out)) {
       const [kind,driverId,day] = JSON.parse(k);
       if (kind === 'day' && day === marker.day
           && markerOwnsTail(marker, driverId, day, value?.eventsByDay, marker.status))
         owners.push(driverId);
     }
     if (owners.length === 1) {
       const owner = owners[0], scoped = key('book',owner,'liveNonDrivingDuty');
       if (out[key('book',owner,'currentStatus')] === marker.status && !Object.hasOwn(out,scoped)) out[scoped] = {...marker,driverId:owner};
     }
   }
 }
 return out;
}`);
replace(handoff,"['manualDrivingSession','currentStatus','currentReason','currentLocation']","['manualDrivingSession','liveNonDrivingDuty','currentStatus','currentReason','currentLocation']");

replace(safety, 'export function applyLiveStatusTransition(events = [], newEvent = {}) {',
  'export function applyLiveStatusTransition(events = [], newEvent = {}, openEventId = undefined) {');
replace(safety,'  if (previous && previous.endMin < insert.startMin) {',`  // The live writer supplies the active driver's recorded session identity.
  // Standalone legacy callers only recognize explicit live-source events.
  const open = previous && (openEventId === undefined
    ? ['live_status','manual_drive_midnight_continuation','live_duty_continuation'].includes(previous.source)
    : !!openEventId && previous.id === openEventId);
  if (open && !previous.paperLogEndV110315 && !previous.syntheticCoverage && !previous.displayOnly && previous.endMin < insert.startMin) {`);
replace(app,'import { appendRecoveredLiveTail, applyLiveStatusTransition,', "import {activeDutyDriver, openDutyEventId} from '../core/timeline/liveDutyOwnership.js';\nimport { appendRecoveredLiveTail, applyLiveStatusTransition,");
replace(app,' : applyLiveStatusTransition(existing, ev);', ' : applyLiveStatusTransition(existing, ev, openDutyEventId(base, day));');
replace(app,'commitTimelineForDay(applyLiveStatusTransition(existing, ev), day, base);', 'commitTimelineForDay(applyLiveStatusTransition(existing, ev, openDutyEventId(base, day)), day, base);');
replace(app,"        currentReason:'Stopped / On Duty',",`        liveNonDrivingDuty:updated.at(-1)?.status === 'ON'
          ? {day,eventId:updated.at(-1).id,status:'ON',driverId:activeDutyDriver(base)} : null,
        currentReason:'Stopped / On Duty',`);
replace(app,'    logbookRouteRemovalsV110370:state.logbookRouteRemovalsV110370 || {},',`    activeDriverId:activeDutyDriver(state),
    liveNonDrivingDuty:state.liveNonDrivingDuty || null,
    manualDrivingSession:state.manualDrivingSession || null,
    logbookRouteRemovalsV110370:state.logbookRouteRemovalsV110370 || {},`);
replace(app,"      if (undoSuppressRef.current) {\n        undoSuppressRef.current = false;",`      if (undoPreviousStateRef.current.activeDriverId !== nextUndoSnapshot.activeDriverId) {
        undoHistoryRef.current = [];
        setUndoNotice(null);
        undoSuppressRef.current = false;
      } else if (undoSuppressRef.current) {
        undoSuppressRef.current = false;`);
replace(app,'    if (!previous) return;\n    undoSuppressRef.current = true;','    if (!previous || previous.activeDriverId !== activeDutyDriver(state)) return;\n    undoSuppressRef.current = true;');
replace(app,'undoPreviousStateRef.current=undoableStateSnapshot(next);undoFingerprintRef.current=','undoHistoryRef.current=[];undoPreviousStateRef.current=undoableStateSnapshot(next);undoFingerprintRef.current=');

replace(editor,'import {syncEditedPickupReferences}', "import {activeDutyDriver, markerOwnsTail, openDutyEventId} from '../../core/timeline/liveDutyOwnership.js';\nimport {syncEditedPickupReferences}");
replace(editor,"const manual=state.manualDrivingSession,gps=state.gpsTrip;const ownedSession=(manual?.active===true&&manual.eventId===last.id&&(!manual.startDay||manual.startDay===day))||(gps?.status==='active'&&gps.eventId===last.id);","const gps=state.gpsTrip;const ownedSession=openDutyEventId(state,day)===last.id||(gps?.status==='active'&&gps.eventId===last.id&&(!gps.driverId||gps.driverId===activeDutyDriver(state)));");
replace(editor,"const liveSource=['live_status','manual_drive_midnight_continuation'].includes(last.source);","");
replace(editor,'(ownedSession||liveSource)','ownedSession');
replace(editor,"  for(const key of ['manualDrivingSession','gpsTrip']) {\n    const session=state[key];\n    if(!session||",`  // A deliberate end or replacement closes the session. Status-only edits
  // of the active row transfer the open session at that same event identity.
  const marker = state.liveNonDrivingDuty;
  if (marker?.day === day || (before && previousLive?.id === before.id)) {
    const tail = events.filter(active).slice().sort((a,b)=>a.startMin-b.startMin).at(-1);
    const driverId = activeDutyDriver(state);
    const changedActive = before && previousLive?.id === before.id && tail?.id === before.id && Object.hasOwn(patch,'status');
    const pointer = changedActive ? {day,eventId:tail.id,status:tail.status,driverId} : marker;
    const keep = markerOwnsTail(pointer,driverId,day,events,next.currentStatus,state.teamLogbooksByDriverId);
    if (changedActive && keep && tail.status === 'D') {
      next = {...next,manualDrivingSession:{active:true,status:'D',eventId:tail.id,startDay:day,driverId,
        startedAt:at.toISOString(),source:'paper_log_edit'}};
    }
    next = {...next,liveNonDrivingDuty:keep && pointer.status !== 'D' ? {...pointer,driverId} : null};
  }
  for(const key of ['manualDrivingSession','gpsTrip']) {
    const session=state[key];
    if(!session||`);

replace(safety, '  preserved.push(insert);\n  return normalizeLogEvents(preserved);', `  // The transition owns only the meeting of the old and new statuses.
  // Re-normalizing the whole day can merge an earlier, explicitly ended row
  // with the following live row and discard the live event's identity.
  const outgoing = preserved.at(-1);
  if (open && outgoing && !outgoing.paperLogEndV110315 && outgoing.endMin === insert.startMin) {
    return [...preserved.slice(0,-1), ...normalizeLogEvents([outgoing,insert])];
  }
  return [...preserved,insert];`);
replace(app, '          gpsTrip:null,\n          manualDrivingSession:null,\n          gpsPanelOpen:false,',
  '          gpsTrip:null,\n          manualDrivingSession:null,\n          liveNonDrivingDuty:null,\n          gpsPanelOpen:false,');
replace(app, '    const imported = normalizeState(applyDayBackupToState(state, payload, targetDay, meta));', `    const replacement = applyDayBackupToState(state, payload, targetDay, meta);
    // A single-day transfer is a set of finite records, even if it reuses IDs.
    const replacingToday = targetDay === localDayKey(new Date(), getHomeTerminalTimeZone(state));
    if (replacingToday || state.liveNonDrivingDuty?.day === targetDay) replacement.liveNonDrivingDuty = null;
    if (replacingToday || state.manualDrivingSession?.startDay === targetDay) replacement.manualDrivingSession = null;
    const imported = normalizeState(replacement);`);
