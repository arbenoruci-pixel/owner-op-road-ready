import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root=process.cwd();
const screen='source/src/modules/logbook/DayLogScreen.jsx';
const graph='source/src/modules/graph/LogGraphV110.jsx';
const geometry='source/src/modules/graph/graphGeometryV110.js';
const app='source/src/app/App.jsx';
const files=new Map();
const digest=s=>createHash('sha256').update(s).digest('hex');
const read=f=>files.get(f) ?? fs.readFileSync(path.join(root,f),'utf8');
function patch(f,from,to) {
  const source=read(f);
  if(source.includes(to)) return;
  assert.equal(source.split(from).length,2,'Duty coverage anchor changed: '+f+' '+from.slice(0,50));
  files.set(f,source.replace(from,()=>to));
}
const locks=JSON.parse(read('module-locks.v1.json'));
const initialScreen=read(screen);
const baseScreenHash='58ec537e1732dc13eb1f06ca9f0e9c270cd38d18e8a49e1cd36449de1b78752b';
const reviewedScreenHash='d6bdc06ef6e84f2b6bdfbdd0d29e550beb442693b762f4b9800adce7269b2c9c';
assert.ok([baseScreenHash,reviewedScreenHash].includes(digest(initialScreen)),'Unreviewed log screen input');
assert.equal(digest(initialScreen),locks.files[screen],'Log screen lock mismatch');
patch(geometry,'function traceGeometry(events = [])','function traceGeometry(events = [], coverageEnd = null)');
patch(geometry,'new Set([0,...rows.flatMap(e => [e.startMin,e.endMin])])',
  'new Set([0,...rows.flatMap(e => [e.startMin,e.endMin]),...(coverageEnd === 1440 ? [1440] : [])])');
patch(graph,"className='',editorBoundaries=false","className='',editorBoundaries=false,coverageEnd=null");
patch(graph,'= traceGeometry(events);','= traceGeometry(events,coverageEnd);');
patch(graph,'<title>{d.type}: {timeLabel(d.start,true)} – {timeLabel(d.end,true)} ({durLabel(d.end-d.start)})</title>',
  "<title>{d.type+': '+timeLabel(d.start,true)+' – '+timeLabel(d.end,true)+' ('+durLabel(d.end-d.start)+')'}</title>");
patch(screen,"import { durLabel, nowMin, timeLabel } from '../../shared/utils/time.js';",
  "import { durLabel, nowMin, timeLabel } from '../../shared/utils/time.js';\nimport {completedDayCoverage} from '../../core/compliance/recordedCoverage.js';\nimport {confirmedGapRange,gapDriver} from '../../core/compliance/historicalGap.js';");
patch(screen,"  const [status, setStatus] = useState(block?.suggestedStatus || 'OFF');",`  const [status, setStatus] = useState('');
  const [selectedFor,setSelectedFor]=useState('');
  const [partial,setPartial]=useState(false);
  const [rangeStart,setRangeStart]=useState(''), [rangeEnd,setRangeEnd]=useState('');
  const blockKey=JSON.stringify([targetDay,gapDriver(state),block?.id,block?.startMin,block?.endMin]);
  const historical = targetDay < localDayKey(new Date(),state.homeTerminalTimeZone);
  const range=partial ? confirmedGapRange(block,rangeStart,rangeEnd) : block && {startMin:block.startMin,endMin:block.endMin};
  const canSave=Boolean(status && range && selectedFor===blockKey);
  const asClock=minute=>String(Math.floor((minute%1440)/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');`);
patch(screen,`    setIndex(0);
    setAdvanceAfterSave(null);
  }, [issue?.id, targetDay]);`,`    const requested=blocks.findIndex(row=>row.startMin===issue._gapStart && row.endMin===issue._gapEnd);
    setIndex(requested < 0 ? 0 : requested);
    setAdvanceAfterSave(null);
  }, [issue?.id,issue?._gapStart,issue?._gapEnd, targetDay]);`);
patch(screen,`    const suggestedStatus = block.suggestedStatus || 'OFF';
    setStatus(suggestedStatus);
    setCity(block.suggestedLocation?.city || state.currentLocation?.city || '');
    setStateCode(block.suggestedLocation?.state || state.currentLocation?.state || '');
    setNote(block.suggestedNote || statusDefaultNote(suggestedStatus));
  }, [block?.id]);`,`    setStatus('');setSelectedFor('');setPartial(false);
    setRangeStart(asClock(block.startMin));setRangeEnd(asClock(block.endMin));
    setCity(historical ? '' : (block.suggestedLocation?.city || state.currentLocation?.city || ''));
    setStateCode(historical ? '' : (block.suggestedLocation?.state || state.currentLocation?.state || ''));
    setNote('');
  }, [blockKey,issue?.id,issue?._gapStart,issue?._gapEnd]);`);
patch(screen,`  function saveAndNext() {
    if (!block) return;
    onSaveCoverageBlock?.({
      day: targetDay,`,`  function saveAndNext() {
    if (!block || !canSave) return;
    onSaveCoverageBlock?.({
      day: targetDay,driverId:gapDriver(state),range,`);
patch(screen,"onClick={() => { setStatus(item); setNote(statusDefaultNote(item)); }}","aria-pressed={selectedFor===blockKey && status===item} onClick={() => { setSelectedFor(blockKey); setStatus(item); setNote(statusDefaultNote(item)); }}");
patch(screen,'        <div className="coverage-wizard-question">What status was true during this time?</div>',`        {historical && <div className="coverage-wizard-fields">
          <label className="wide"><input type="checkbox" checked={partial} onChange={e=>setPartial(e.target.checked)}/> Use part of this gap</label>
          {partial && <><label>Confirmed from<input type="time" value={rangeStart} onChange={e=>setRangeStart(e.target.value)}/></label>
            <label>Confirmed through<input type="time" value={rangeEnd} onChange={e=>setRangeEnd(e.target.value)}/></label>
            {!range && <small role="status">Choose a time range inside this gap.</small>}</>}
        </div>}
        <div className="coverage-wizard-question">What status was true during this time?</div>`);
patch(screen,'<button type="button" onClick={saveAndNext}>Save and next</button>','<button type="button" disabled={!canSave} onClick={saveAndNext}>Save and next</button>');
patch(screen,'  const canOpenNextDay = String(state.activeDay || \'\') < todayKey;',`  const canOpenNextDay = String(state.activeDay || '') < todayKey;
  const completedView=state.activeDay < clockV110.day && !state.selectMode && !isMoving;
  const gapReview=activeTab==='log' && completedView ? completedDayCoverage(state,state.activeDay) : null;
  function openRecordedGap(gap) {
    const group=buildDotOfficerCheck(state,state.activeDay).coverageGroup;
    if(group) setCoverageWizardIssue({...group,_wizardRootDay:state.activeDay,_gapStart:gap.startMin,_gapEnd:gap.endMin});
  }`);
patch(screen,`          <LogGraph
            events={eventListEvents}`,`          <LogGraph
            events={eventListEvents}
            coverageEnd={completedView ? 1440 : null}`);
patch(screen,`            onEmptyTap={() => onSelect(null)}
          />`,`            onEmptyTap={() => onSelect(null)}
          />
          {gapReview?.gaps.length>0 && <>
            {gapReview.issues.some(issue=>!issue.code.startsWith('missing_recorded_interval_'))
              ? <p role="status">Review the invalid or overlapping entries before confirming missing time.</p>
              : <div className="coverage-gap-actions" aria-label="Unrecorded time">
                {gapReview.gaps.map(gap=><button key={gap.startMin+'-'+gap.endMin} type="button"
                  aria-label={'Review missing time '+timeLabel(gap.startMin)+' – '+timeLabel(gap.endMin)}
                  onClick={()=>openRecordedGap(gap)}>Review missing time · {timeLabel(gap.startMin)} – {timeLabel(gap.endMin)}</button>)}
                </div>}
          </>}`);
patch(app,"import { runExternalCommand, preserveRecordedDays, readLogbookDayState, applyDayFormEdit }",
  "import {addConfirmedHistoricalGap} from '../core/compliance/historicalGap.js';\nimport { runExternalCommand, preserveRecordedDays, readLogbookDayState, applyDayFormEdit }");
patch(app,`  function saveCoverageBlock(payload = {}) {
    const block = payload.block || {};`,`  function saveCoverageBlock(payload = {}) {
    if (payload.day && payload.day < localDayKey(new Date(),getHomeTerminalTimeZone(state))) {
      setState(s=>{
        const next=addConfirmedHistoricalGap(s,payload);
        return next===s ? s : markDayRecert(next,payload.day);
      });
      return;
    }
    const block = payload.block || {};`);
patch(app,"import '../ipad-logbook-v110470.css';","import '../ipad-logbook-v110470.css';\nimport '../modules/logbook/historicalGap.css';");
assert.equal(digest(read(screen)),reviewedScreenHash,'Unexpected materialized log screen');
fs.copyFileSync(path.join(here,'historicalGap.css'),path.join(root,'source/src/modules/logbook/historicalGap.css'));
fs.copyFileSync(path.join(here,'historicalGap.js'),path.join(root,'source/src/core/compliance/historicalGap.js'));
for(const [file,body] of files) fs.writeFileSync(path.join(root,file),body);
if(files.has(screen)) {
  locks.files[screen]=reviewedScreenHash;
  fs.writeFileSync(path.join(root,'module-locks.v1.json'),JSON.stringify(locks,null,2)+'\n');
}
console.log('Completed-day gap review installed');
