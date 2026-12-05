import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

const screen='source/src/modules/logbook/DayLogScreen.jsx';
const graph='source/src/modules/graph/LogGraphV110.jsx';
const app='source/src/app/App.jsx';
const lockPath='module-locks.v1.json';
const read=file=>readFileSync(file,'utf8');
const digest=body=>createHash('sha256').update(body).digest('hex');
function replace(source,from,to) {
  assert.equal(source.split(from).length,2,'Expected one shared-boundary anchor: '+from.slice(0,70));
  return source.replace(from,()=>to);
}
const inputScreen='d6bdc06ef6e84f2b6bdfbdd0d29e550beb442693b762f4b9800adce7269b2c9c';
const approvedScreen='c024050139f8eec7e818e63594f07132fb1c35e6e6bae9291dd2c03e2a9069d8';
let daySource=read(screen), graphSource=read(graph), appSource=read(app);
const locks=JSON.parse(read(lockPath));
assert.equal(digest(daySource),locks.files[screen],'Unexpected daily screen lock');
if (!daySource.includes('<SharedBoundaryPanel')) {
  assert.equal(digest(daySource),inputScreen,'Unexpected daily screen input');
  daySource=replace(daySource,"import {completedDayCoverage}", "import SharedBoundaryPanel from './SharedBoundaryPanel.jsx';\nimport {completedDayCoverage}");
  daySource=replace(daySource,'onQuickShift, onMoveSelected,','onQuickShift, onSaveSharedBoundary, onMoveSelected,');
  daySource=replace(daySource,'          <LogGraph\n            events={eventListEvents}',
    `          <SharedBoundaryPanel state={state} enabled={!state.selectMode && !isMoving && !state.sheet} onCommit={onSaveSharedBoundary}>
            {boundaryProps=><LogGraph {...boundaryProps}
            events={eventListEvents}`);
  daySource=replace(daySource,'            onEmptyTap={() => onSelect(null)}\n          />',
    '            onEmptyTap={() => onSelect(null)}\n          />}\n          </SharedBoundaryPanel>');
}
assert.equal(digest(daySource),approvedScreen,'Unexpected edited daily screen');
if (!graphSource.includes('onSharedMove')) {
  graphSource=replace(graphSource,"import { timeLabel, durLabel }", "import SharedBoundaryHandles from './SharedBoundaryHandles.jsx';\nimport { timeLabel, durLabel }");
  graphSource=replace(graphSource,'editorBoundaries=false,coverageEnd=null','editorBoundaries=false,coverageEnd=null,sharedBoundaries=[],onSharedMove');
  graphSource=replace(graphSource,"    {editable && ['start','end'].map",`    {onSharedMove && sharedBoundaries.length>0 && <SharedBoundaryHandles boundaries={sharedBoundaries} onMove={onSharedMove} />}
    {editable && ['start','end'].map`);
}
if (!appSource.includes('function saveSharedDutyBoundary(')) {
  appSource=replace(appSource,"import DayLogScreen from '../modules/logbook/DayLogScreen.jsx';",`import DayLogScreen from '../modules/logbook/DayLogScreen.jsx';
import {applySharedDutyBoundary} from '../modules/logbook/sharedDutyBoundary.js';
import '../modules/logbook/sharedDutyBoundary.css';`);
  appSource=replace(appSource,'  function applyShift(delta, options = {}) {',`  function saveSharedDutyBoundary(command) {
    let outcome={ok:false,error:'The log changed. Reopen the status change.'};
    const at=new Date();
    flushSync(()=>setState(current=>{
      if (current.activeDay!==command.boundary.day || current.selectMode || current.sheet) return current;
      outcome=applySharedDutyBoundary(current,command,at);
      return outcome.ok && outcome.changed ? outcome.state : current;
    }));
    return outcome;
  }

  function applyShift(delta, options = {}) {`);
  appSource=replace(appSource,'        onQuickShift={applyShift}','        onQuickShift={applyShift}\n        onSaveSharedBoundary={saveSharedDutyBoundary}');
}
for (const [source,dest] of [
  ['uiPanel.jsx','source/src/modules/logbook/SharedBoundaryPanel.jsx'],
  ['uiHandles.jsx','source/src/modules/graph/SharedBoundaryHandles.jsx'],
  ['ui.css','source/src/modules/logbook/sharedDutyBoundary.css'],
]) copyFileSync(new URL('./'+source,import.meta.url),dest);
writeFileSync(screen,daySource);
writeFileSync(graph,graphSource);
writeFileSync(app,appSource);
locks.files[screen]=approvedScreen;
writeFileSync(lockPath,JSON.stringify(locks,null,2)+'\n');
