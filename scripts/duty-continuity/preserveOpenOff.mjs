import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';

const file = 'source/src/modules/logbook/logIntegrityV1051.js';
const original = readFileSync(file, 'utf8');
let source = original;
function replace(before, after) {
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, 'Unexpected midnight repair anchor: ' + before);
  source = source.replace(before, () => after);
}

replace('export const LOG_INTEGRITY_VERSION_V1051 =',
  `import {activeDutyDriver, openDutyEventId} from '../../core/timeline/liveDutyOwnership.js';

export const LOG_INTEGRITY_VERSION_V1051 =`);
replace('function repairMidnightContinuationV1051(eventsByDay = {}, now = Date.now()) {',
  'function repairMidnightContinuationV1051(eventsByDay, now, state) {');
replace('const midnight = repairMidnightContinuationV1051(eventsByDay, now);',
  'const midnight = repairMidnightContinuationV1051(eventsByDay, now, state);');
replace('  if (!wrongDrivingReference) return { changed:false, eventsByDay, change:null };',
  `  if (!wrongDrivingReference) return { changed:false, eventsByDay, change:null };
  // Legacy cleanup relabels a midnight OFF as a finite record. Doing that to
  // the driver's verified open row strands its cursor at the last app reload.
  if (event.id && (!event.driverId || event.driverId === activeDutyDriver(state)) &&
      openDutyEventId(state, day) === event.id) {
    return { changed:false, eventsByDay, change:null };
  }`);
if (source !== original) writeFileSync(file, source);
