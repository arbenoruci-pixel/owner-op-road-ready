import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';

copyFileSync(new URL('./sharedDutyBoundary.js', import.meta.url),
  'source/src/modules/logbook/sharedDutyBoundary.js');

copyFileSync(new URL('./undoInspection.js', import.meta.url),
  'source/src/modules/logbook/undoInspection.js');

const app = 'source/src/app/App.jsx';
const before = readFileSync(app, 'utf8');
const previous = 'inspectionByDay:current.inspectionByDay || {},';
if (!before.includes('inspectionsAfterBoundaryUndo(current,previous)')) {
  assert.equal(before.split(previous).length, 2, 'Expected the active-driver Undo inspection mapping');
  const anchor = "import DayLogScreen from '../modules/logbook/DayLogScreen.jsx';";
  assert.equal(before.split(anchor).length, 2);
  writeFileSync(app, before.replace(anchor, anchor + "\nimport {inspectionsAfterBoundaryUndo} from '../modules/logbook/undoInspection.js';")
    .replace(previous, 'inspectionByDay:inspectionsAfterBoundaryUndo(current,previous),'));
}
