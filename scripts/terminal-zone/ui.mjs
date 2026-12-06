import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';

function patch(file, before, after) {
  const source = fs.readFileSync(file, 'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, 'Log time zone anchor changed in ' + file + ': ' + before.slice(0, 80));
  fs.writeFileSync(file, source.replace(before, () => after));
}

const day = 'source/src/modules/logbook/DayLogScreen.jsx';
const home = 'source/src/modules/logbook/LogbookHomeScreen.jsx';
const sheet = 'source/src/shared/ui/TimeZoneSheet.jsx';
const lockFile = 'module-locks.v1.json';
const locks = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
const screenHash = () => createHash('sha256').update(fs.readFileSync(day)).digest('hex');
const before = 'bf52847d9166aa95149025920b800a33ea01655b16b63659ccee6248c4f9e094';
const after = '178929f2ff300e020a1561fb62d770fe6d00cdb59aaae806674d4040f32142e2';
assert.ok([before, after].includes(locks.files[day]), 'Unexpected log time zone screen lock');
assert.ok([locks.files[day], after].includes(screenHash()), 'Unexpected log time zone screen source');

for (const file of ['LogZoneControl.jsx', 'terminalZone.css']) {
  fs.copyFileSync(new URL(file, import.meta.url), 'source/src/shared/ui/' + file);
}
patch('app/layout.jsx', "import '../source/src/styles.css';",
  "import '../source/src/styles.css';\nimport '../source/src/shared/ui/terminalZone.css';");
const control = "import LogZoneControl from '../../shared/ui/LogZoneControl.jsx';";
patch(home, "import { addDays, localDayKey } from '../../shared/utils/date.js';",
  control + "\nimport {useLogbookClockV110} from '../../shared/utils/useLogbookClockV110.js';\nimport {addDays} from '../../shared/utils/date.js';");
patch(home, '  onOpenTransfer,', '  onOpenTransfer,\n  onTimeZone,');
patch(home, `  const today = localDayKey();
  const [targetDay, setTargetDay] = useState(today);`,
  `  const clock = useLogbookClockV110(state);
  const today = clock.day;
  const [selectedDay, setTargetDay] = useState('');
  const targetDay = selectedDay && selectedDay <= today ? selectedDay : today;`);
patch(home, 'calculateHosClocks(state, new Date()), [state]', 'calculateHosClocks(state, clock.at), [state, today, clock.minute]');
patch(home, '        <button type="button" className="logbook-transfer-card-v106" onClick={onOpenTransfer}>',
  `        <LogZoneControl state={state} clock={clock} onTimeZone={onTimeZone} />
        <button type="button" className="logbook-transfer-card-v106" onClick={onOpenTransfer}>`);

patch(day, "import { homeTerminalConfigFromState } from '../../core/time/homeTerminalTime.js';", control);
patch(day, '  onCertify, onTools, onDayTransfer,', '  onCertify, onTools, onTimeZone, onDayTransfer,');
patch(day, '  const tz = homeTerminalConfigFromState(state);\n  const todayKey = localDayKey();',
  '  const todayKey = clockV110.day;\n  // Navigation and the zone label use the same home-terminal clock.');
patch(day, '      <div className="log-timezone-note">Home terminal · {tz.shortLabel} · {tz.timeZone}</div>',
  `      <div className="log-timezone-note">
        <LogZoneControl state={state} clock={clockV110} day={state.activeDay} onTimeZone={onTimeZone} />
      </div>`);

patch(sheet, '  getHomeTerminalTimeZone,\n  homeTerminalMinute,\n  isValidTimeZone,',
  '  isValidTimeZone,\n  timeZoneDisplayName,');
patch(sheet, "import { timeLabel } from '../utils/time.js';",
  `import { timeLabel } from '../utils/time.js';
import {useLogbookClockV110} from '../utils/useLogbookClockV110.js';
import {preferredZone} from '../../core/time/driverZone.js';`);
patch(sheet, `  const activeZone = getHomeTerminalTimeZone(state);
  const [custom, setCustom] = React.useState(activeZone || DEFAULT_HOME_TERMINAL_TIMEZONE);
  const [error, setError] = React.useState('');
  const nowMinute = homeTerminalMinute(new Date(), activeZone);`,
  `  const {timeZone:activeZone, minute:nowMinute} = useLogbookClockV110(state);
  const requested = preferredZone(state);
  const scheduled = requested !== activeZone;
  const [custom, setCustom] = React.useState(requested || DEFAULT_HOME_TERMINAL_TIMEZONE);
  const [error, setError] = React.useState('');`);
patch(sheet, '<button onClick={onClose}>‹</button>', '<button type="button" aria-label="Close log time zone" onClick={onClose}>‹</button>');
patch(sheet, '          <small>Default for MC871792/Narta Express is Eastern Time. Changing this does not convert existing log event times.</small>',
  `          {scheduled && <>
            <small className="rr-zone-scheduled">Pending · {timeZoneDisplayName(requested)} ({requested}). The change starts on the next log day that allows it without overlapping recorded or active duty.</small>
            <button type="button" className="rr-zone-cancel" onClick={() => saveZone(activeZone)}>Cancel change</button>
          </>}
          <small>Saved entries keep their recorded dates and times. Signed logs keep their original time zone.</small>`);
patch(sheet, "              className={`timezone-option ${activeZone === zone.value ? 'active' : ''}`}",
  `              className={'timezone-option' + (activeZone === zone.value ? ' active' : scheduled && requested === zone.value ? ' scheduled' : '')}
              aria-current={activeZone === zone.value ? 'true' : undefined}
              aria-pressed={requested === zone.value}`);
patch(sheet, '              <b>{zone.label}</b>',
  `              <b>{zone.label}{activeZone === zone.value ? ' · Current' : requested === zone.value ? ' · Pending' : ''}</b>`);
patch(sheet, '<strong>{error}</strong>', '<strong role="alert">{error}</strong>');
patch(sheet, 'placeholder="America/New_York"', 'placeholder="America/Chicago"');

assert.equal(screenHash(), after, 'Reviewed log time zone screen changed');
locks.files[day] = after;
fs.writeFileSync(lockFile, JSON.stringify(locks, null, 2) + '\n');
