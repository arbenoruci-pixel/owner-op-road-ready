import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';

const directory = 'source/src/modules/logbook/';
for (const name of ['sign-action.js', 'UnsignedSigningSession.jsx']) {
  copyFileSync(new URL(name, import.meta.url), directory + name);
}
const app = 'source/src/app/App.jsx';
let text = readFileSync(app, 'utf8');
function replaceOnce(before, after) {
  assert.equal(text.split(before).length, 2, 'Check the existing signature handler before integration: ' + before.slice(0, 70));
  text = text.replace(before, () => after);
}

if (!text.includes("from '../modules/logbook/UnsignedSigningSession.jsx'")) {
  replaceOnce("import UnsignedLogsScreen from '../modules/logbook/UnsignedLogsScreen.jsx';",
    "import UnsignedSigningSession from '../modules/logbook/UnsignedSigningSession.jsx';");

  // Use the same certification writer after the equivalent worker review.
  // The normal day editor continues its existing synchronous validation.
  replaceOnce('function signLogDay(day = state.activeDay, payload = {}) {',
    'function signLogDay(day = state.activeDay, payload = {}, reviewedSelection) {');
  const start = '      const preparedForSignV11026 = materializeCarriedDayForCertificationV11026(state, day);';
  const end = '      if (confirmMessage && !window.confirm(confirmMessage)) return;';
  const existingChecks = text.slice(text.indexOf(start), text.indexOf(end) + end.length);
  assert.ok(existingChecks.startsWith(start) && existingChecks.endsWith(end));
  replaceOnce(existingChecks, '      if (!reviewedSelection) {\n' +
    existingChecks.split('\n').map(line => line ? '  ' + line : '').join('\n') + '\n      }');
  replaceOnce('      const signingTimeV110 = Date.now();\n      setState(s => {',
    '      const signingTimeV110 = Date.now();\n      setState(s => {\n        if (reviewedSelection && (s !== savedState || !reviewedSelection())) return s;');

  // The batch handler is reached only from the unsigned list.
  replaceOnce('function signLogDays(days = []) {', 'function signLogDays(days, reviewedSelection) {');
  const batchStart = '    const preparedBatchV11026 = uniqueDays.reduce';
  const batchEnd = '    const batchSigningTimeV110 = Date.now();';
  const batchChecks = text.slice(text.indexOf(batchStart), text.indexOf(batchEnd));
  assert.ok(batchChecks.startsWith(batchStart) && batchChecks.includes('Review before signing listed logs:'));
  replaceOnce(batchChecks, '');
  replaceOnce('    const batchSigningTimeV110 = Date.now();\n    setState(s => {',
    '    const batchSigningTimeV110 = Date.now();\n    setState(s => {\n      if (s !== savedState || !reviewedSelection()) return s;');
  replaceOnce('      <UnsignedLogsScreen\n      state={state}', '      <UnsignedSigningSession\n      state={state}\n      currentBook={() => accountLiveRef.current}');
  replaceOnce('      onSignDay={(day)=>signLogDay(day, {})}', '      onSignDay={(day, valid)=>signLogDay(day, {}, valid)}');
  writeFileSync(app, text);
}
