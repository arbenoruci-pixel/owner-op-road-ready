import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';

const panel = 'source/src/modules/logbook/LogCheckPanel.jsx';
const sharedImport = "import RecoveryLink from '../cloud/RecoveryLink.jsx';";
const previousImport = "import RecoveryLink from './RecoveryLink.jsx';";
let source = readFileSync(panel, 'utf8');
assert.ok(source.includes('import {locationWarnings}'), 'Install recorded location review first');
for (const name of ['RecoveryLink.jsx', 'recoveryHandoff.js']) {
  copyFileSync(new URL('./' + name, import.meta.url), 'source/src/modules/cloud/' + name);
}
if (source.includes(previousImport)) {
  writeFileSync(panel, source.replace(previousImport, sharedImport));
} else if (!source.includes(sharedImport)) {
  const oldLink = /<a href="\/logbook-recovery#confirmed-duty" lang="sq" style=\{\{display:'inline-flex',[\s\S]*?Rregullo ndërprerjet\s*<\/a>/g;
  if (source.includes('/logbook-recovery#confirmed-duty')) {
    assert.equal([...source.matchAll(oldLink)].length, 1, 'Expected the existing correction link');
    source = source.replace(oldLink, '<RecoveryLink/>');
  } else {
    const insertion = '      {open && (';
    assert.equal(source.split(insertion).length, 2, 'Expected the Log Check disclosure');
    source = "import {activeDutyDriver} from '../../core/timeline/liveDutyOwnership.js';\n" + source;
    source = source.replace(insertion,`      {state.view === 'day' && activeDutyDriver(state) === 'driver_primary' &&
        !state.dotPreparationReturn && !state.sheet && !state.selectMode && state.currentStatus !== 'D' && (
        <RecoveryLink/>
      )}

${insertion}`);
  }
  writeFileSync(panel, sharedImport + '\n' + source);
}
