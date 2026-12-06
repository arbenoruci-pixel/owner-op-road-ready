import assert from 'node:assert/strict';
import fs from 'node:fs';

for (const file of ['driverZone.js','useAccountZone.js']) {
  fs.copyFileSync(new URL(file,import.meta.url), 'source/src/core/time/' + file);
}
const app = 'source/src/app/App.jsx';
let source = fs.readFileSync(app,'utf8');
function patch(before, after) {
  if (source.includes(after)) return;
  assert.equal(source.split(before).length,2,'Terminal clock anchor changed: ' + before.slice(0,100));
  source = source.replace(before,() => after);
}

patch("import TimeZoneSheet from '../shared/ui/TimeZoneSheet.jsx';",
  `import TimeZoneSheet from '../shared/ui/TimeZoneSheet.jsx';
import {chooseDriverZone, resolveDriverZone} from '../core/time/driverZone.js';
import {useAccountZone} from '../core/time/useAccountZone.js';`);
patch("      homeTerminalTimeZoneLabel: 'Eastern Time',",
  '      homeTerminalTimeZoneLabel: timeZoneDisplayName(DEFAULT_HOME_TERMINAL_TIMEZONE),');
patch('  const [offlineHydrated, setOfflineHydrated] = useState(false);',
  `  const [offlineHydrated, setOfflineHydrated] = useState(false);
  useAccountZone(state, setState, offlineHydrated);`);
patch('    const [saved, durableInspectionByDay] = await Promise.all([',
  '    const [stored, durableInspectionByDay] = await Promise.all([');
patch('    if (saved) {\n      const savedWithDurableInspections',
  '    if (stored) {\n      const saved = resolveDriverZone(stored);\n      const savedWithDurableInspections');
patch('const apply=e=>{const next=e.detail;if(!next)return;lastEventsByDayRef.current',
  'const apply=e=>{if(!e.detail)return;const next=resolveDriverZone(e.detail);lastEventsByDayRef.current');
patch('        const today = localDayKey(now, getHomeTerminalTimeZone(s));\n        const rolled = rolloverActiveDrivingIfNeeded(s, now);',
  `        const book = s.sheet || s.selectMode ? s : resolveDriverZone(s, now);
        const today = localDayKey(now, getHomeTerminalTimeZone(book));
        const rolled = rolloverActiveDrivingIfNeeded(book, now);`);
patch('      const next = switchTeamDriver(s, driverId, day);',
  '      const next = resolveDriverZone(switchTeamDriver(s, driverId, day));');
patch('onApplyTransfer={next => setState(next)}', 'onApplyTransfer={next => setState(resolveDriverZone(next))}');

const saveStart = source.indexOf('  function saveHomeTerminalTimeZone(payload = {}) {');
const saveEnd = source.indexOf('  async function buildManualBackup(',saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart);
const original = source.slice(saveStart,saveEnd);
assert.ok(original.includes('persistHomeTerminalTimeZone(') && original.includes('sheet:null'));
source = source.slice(0,saveStart) + `  function saveHomeTerminalTimeZone(payload = {}) {
    const zone = payload.timeZone || payload.homeTerminalTimeZone;
    const now = new Date();
    const chosen = chooseDriverZone(state, zone, now);
    persistHomeTerminalTimeZone(getHomeTerminalTimeZone(chosen));
    setState(current => ({...chooseDriverZone(current, zone, now), sheet:null}));
  }

  function openLogTimeZone() {
    setState(current => ({...current, sheet:{type:'timezone'}}));
  }

` + source.slice(saveEnd);
patch('        onOpenTransfer={()=>setState(s=>openWorkspace(s,\'backup\'))}\n      />',
  `        onOpenTransfer={()=>setState(s=>openWorkspace(s,'backup'))}
        onTimeZone={openLogTimeZone}
      />
      {state.sheet?.type === 'timezone' && <TimeZoneSheet state={state} onClose={()=>setState(s=>({...s,sheet:null}))} onSave={saveHomeTerminalTimeZone} />}`);
patch("        onTools={()=>setState(s=>({ ...s, sheet:{ type:'tools' } }))}",
  "        onTimeZone={openLogTimeZone}\n        onTools={()=>setState(s=>({ ...s, sheet:{ type:'tools' } }))}");
patch("onTimeZone={()=>setState(s=>({ ...s, sheet:{ type:'timezone' } }))} updateState=", 'onTimeZone={openLogTimeZone} updateState=');
fs.writeFileSync(app,source);
