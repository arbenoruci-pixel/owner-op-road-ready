import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';

const editor = 'source/src/modules/logbook/eventEditingV110.js';
const bulk = 'source/src/core/timeline/bulkShiftV110409.js';

function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length, 2, 'Unexpected shared-duty guard anchor: ' + before.slice(0, 90));
  return text.replace(before, () => after);
}

let editSource = readFileSync(editor, 'utf8');
let bulkSource = readFileSync(bulk, 'utf8');
copyFileSync('scripts/shared-duty/coverageGuard.js', 'source/src/core/timeline/coverageGuard.js');

if (!editSource.includes("from '../../core/timeline/coverageGuard.js'")) {
  editSource = "import {dutyCoverageError,isRecordedDutyRow} from '../../core/timeline/coverageGuard.js';\n" + editSource;
  const oldRowFilter = "e=>e&&!e.voided&&!e.syntheticCoverage&&!e.displayOnly&&!e.carriedFromPreviousDay&&!e.synthetic&&!e.continuityGenerated&&!['timeline_continuity','carryover','display','display_timeline'].includes(e.source)";
  editSource = replaceOnce(editSource, 'const active='+oldRowFilter+';', 'const active=isRecordedDutyRow;');
  editSource = replaceOnce(editSource, '.filter('+oldRowFilter+')', '.filter(isRecordedDutyRow)');
  // Run after the real preview has updated open-session ownership and live
  // endpoints. Apply calls the same preview against the current state again.
  editSource = replaceOnce(editSource, 'function resultFor(state,command,result,at,before,patch={}) {',
    `function protectedDutyPreview(projected,candidate,day,at,confirmedRange) {
  if (!candidate.ok) return candidate;
  const saved=elapsedRows(candidate.state,day,at);
  const error=dutyCoverageError(projected.rows,saved.rows,confirmedRange);
  return error ? {ok:false,error} : candidate;
}
function resultFor(state,command,result,at,before,patch={}) {`);
  editSource = replaceOnce(editSource, '  return resultFor(state,command,result,at,before,changes);',
    '  return protectedDutyPreview(projected,resultFor(state,command,result,at,before,changes),day,at);');
  editSource = replaceOnce(editSource, '  return resultFor(state,command,result,at);',
    '  return protectedDutyPreview(projected,resultFor(state,command,result,at),day,at,event);');
  writeFileSync(editor, editSource);
}

if (!bulkSource.includes("from './coverageGuard.js'")) {
  bulkSource = "import {dutyCoverageError,isRecordedDutyRow} from './coverageGuard.js';\n" + bulkSource;
  const start = bulkSource.indexOf('const excluded = new Set(');
  const end = bulkSource.indexOf('export const shiftRows');
  assert.ok(start >= 0 && end > start, 'Missing bulk row filter');
  bulkSource = replaceOnce(bulkSource, bulkSource.slice(start, end), 'const real = isRecordedDutyRow;\n');
  bulkSource = replaceOnce(bulkSource,
    '  const after = new Map(result.events.map(e => [e.id, e]));',
    `  const coverageError = dutyCoverageError(rows, result.events);
  if (coverageError) return blocked(coverageError);
  const after = new Map(result.events.map(e => [e.id, e]));`);
  writeFileSync(bulk, bulkSource);
}
