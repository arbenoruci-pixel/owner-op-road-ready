import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const editor = 'source/src/modules/logbook/eventEditingV110.js';
let source = readFileSync(editor,'utf8');
function replaceOnce(text,before,after) {
  assert.equal(text.split(before).length,2,'Unexpected Insert source: '+before.slice(0,80));
  return text.replace(before,()=>after);
}
const start = 'function insertSessionStateV110316(';
const end = '  if(!event?.id||rows.some(';
assert.equal(source.split(start).length,2);
assert.equal(source.split(end).length,2);
const prior = source.slice(source.indexOf(start),source.indexOf(end));
assert.equal(createHash('sha256').update(prior).digest('hex'),
  '3d557b1487747f8bd7c1b0c8c58e475d7be024115ec6e29350926a14dc4559c0','Unexpected legacy Insert implementation');
source = replaceOnce(source,prior,`export function previewLogbookInsertOverride(state,{day,event,expectedRows},at=new Date()) {
  const originalRows = state.eventsByDay?.[day] || [];
  if (expectedRows && !equal(originalRows,expectedRows)) return {ok:false,error:'The day changed while Insert was open. Reopen it before saving.'};
  const clock = logbookClock(state,at);
  if (day === clock.day) {
    // Apply the same owned session rollover as a normal live tick. A bounded
    // row, a missing session, or a previous driver's status cannot supply time.
    state = advanceOpenDuty(state,{today:day,minute:clock.minute});
    if (!Object.hasOwn(state,'liveNonDrivingDuty')) state = {...state,liveNonDrivingDuty:null};
  }
  const command = {day,event}, rows = state.eventsByDay?.[day] || [];
`);
source = replaceOnce(source,
  "  const projected=insertRowsV110316(state,day,event,at), result=replaceInterval(projected.rows,null,{...event,source:'manual'});",
  `  // A historical insert confirms only its own interval. The saved endpoints
  // remain authoritative, including when a read-only inspection shows a carry.
  const projected = day === clock.day ? elapsedRows(state,day,at) : {rows};
  const result = replaceInterval(projected.rows,null,{...event,source:'manual'});`);
source = replaceOnce(source,
  "import {confirmedDrivingDayView} from './drivingDayViewV110372.js';\nimport { previousRecordedDuty } from '../../core/timeline/knownMidnightCarry.js';",
  "import {advanceOpenDuty} from '../../core/timeline/openDutyContinuity.js';");
writeFileSync(editor,source);

const view = 'source/src/modules/logbook/projectDutyView.js';
const preview = readFileSync(view,'utf8');
writeFileSync(view,replaceOnce(preview,'  const clock=logbookClock(state,at);',`  const clock=logbookClock(state,at);
  // The Insert draft already contains any rollover proven by the open session.
  if (day===clock.day) return projectLogbookEvents(state,day,at);`));
