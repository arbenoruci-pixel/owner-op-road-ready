import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';

const panel = 'source/src/modules/logbook/LogCheckPanel.jsx';
let source = readFileSync(panel, 'utf8');
const destination = '/logbook-recovery#confirmed-duty';
assert.ok(source.includes('import {locationWarnings}'), 'Install recorded location review first');

if (!source.includes(destination)) {
  const insertion = '      {open && (';
  assert.equal(source.split(insertion).length, 2, 'Expected the Log Check disclosure');
  source = "import {activeDutyDriver} from '../../core/timeline/liveDutyOwnership.js';\n" + source;
  source = source.replace(insertion, `      {state.view === 'day' && activeDutyDriver(state) === 'driver_primary' &&
        !state.dotPreparationReturn && !state.sheet && !state.selectMode && state.currentStatus !== 'D' && (
        <a href="${destination}" lang="sq" style={{display:'inline-flex',alignItems:'center',
          minHeight:44,padding:'0 12px',fontWeight:700,textDecoration:'underline'}}>
          Rregullo ndërprerjet
        </a>
      )}

${insertion}`);
  writeFileSync(panel, source);
}
