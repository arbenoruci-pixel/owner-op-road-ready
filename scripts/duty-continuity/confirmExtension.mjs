import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

function install(path, changes) {
  let source=readFileSync(path,'utf8');
  for(const [before,after] of changes) {
    assert.equal(source.split(before).length,2,'Unexpected duty editor anchor: '+before.slice(0,90));
    source=source.replace(before,()=>after);
  }
  writeFileSync(path,source);
}
copyFileSync(new URL('./paperEdit.js',import.meta.url),'source/src/modules/logbook/paperEdit.js');
const preview = '  return protectedDutyPreview(projected,resultFor(state,command,result,at,before,changes),day,at);';
const header='export function previewLogbookEditorOverride(state,{day,id,patch={},expected,expectedRows},at=new Date()) {';
install('source/src/modules/logbook/eventEditingV110.js',[
  [header,`import {samePaperSnapshot,paperCoveragePreview} from './paperEdit.js';

export function previewLogbookEditorOverride(state,{day,id,patch={},expected,expectedRows,editDriverId},at=new Date()) {
  const manual=editDriverId!==undefined;
  const clock=logbookClock(state,at);
  let continueLive=false;
  if (manual) {
    const rows=state.eventsByDay?.[day] || [];
    const liveId=openDutyEventId(state,day);
    if (editDriverId!==activeDutyDriver(state) || day!==state.activeDay || !id ||
        !expected || !equal(expected,expectedRows?.find?.(row=>row?.id===id)) ||
        !samePaperSnapshot(rows,expectedRows,id,liveId) ||
        rows.some(row=>active(row) && row.driverId && row.driverId!==editDriverId))
      return {ok:false,error:'The log changed. Reopen this entry to see the latest times.'};
    expectedRows=rows;
    expected=rows.find(row=>row?.id===id);
    // Midnight ends today's page, not the driver's ongoing session. Never
    // pre-record future hours. Leave the current writer in charge of the end.
    if (day===clock.day && id===liveId && patch.endMin===1440) {
      patch={...patch};
      delete patch.endMin;
      continueLive=true;
    } else if (day>clock.day || (day===clock.day && patch.endMin>clock.minute)) {
      return {ok:false,error:'Choose an elapsed time. An active status continues automatically.'};
    }
    if (day===clock.day && patch.startMin>clock.minute)
      return {ok:false,error:'Choose a start time that has already passed.'};
  }`],
  ['if(!Object.keys(changes).length)return {ok:true,changed:false,events:rows,changedIds:[],neighborIds:[],state};',
   'if(!Object.keys(changes).length)return {ok:true,changed:false,events:rows,changedIds:[],neighborIds:[],state,continueLive};'],
  [preview,`  const candidate=resultFor(state,command,result,at,before,changes);
  if (!manual || !candidate.ok) return protectedDutyPreview(projected,candidate,day,at);
  const saved=elapsedRows(candidate.state,day,at);
  const review=paperCoveragePreview(projected.rows,saved.rows,after,active);
  if (review.error) return {ok:false,error:review.error};
  return {...candidate,continueLive,paperChanges:review.changes};`],
  ['const entry={kind,targetId:command.id||command.event.id,',
   'const entry={kind,...(result.paperChanges?.length ? {paperChanges:result.paperChanges} : {}),targetId:command.id||command.event.id,'],
]);
install('source/src/app/App.jsx',[
  ['const command = {day:patch.day,id,patch:patch.patch,expected:patch.expected,expectedRows:patch.expectedRows};',
   'const command = {day:patch.day,id,patch:patch.patch,expected:patch.expected,expectedRows:patch.expectedRows,editDriverId:patch.editDriverId};'],
]);
const alert='{previewResultV11023?.ok===false && <p role="alert" className="editor-help-v110 motive-override-help-v11023 blocked">{previewResultV11023.error}</p>}';
install('source/src/modules/editor/EditEventSheet.jsx',[
  ['  const previewResultV11023 = rangeErrorV110',`  const editDriverId=useMemo(()=>logbookContext.activeDriverId || logbookContext.teamDrivers?.[0]?.id || 'driver_primary',[dayV110,event.id]);
  const previewResultV11023 = rangeErrorV110`],
  ['expectedRows:initialRowsV11023},clockV110.at);','expectedRows:initialRowsV11023,editDriverId},clockV110.at);'],
  ['expectedRows:initialRowsV11023,patch});','expectedRows:initialRowsV11023,editDriverId,patch});'],
  [alert,alert+`
        {previewResultV11023.continueLive && <p role="status">This status stays active across midnight until you change it. Only elapsed time is logged.</p>}
        {previewResultV11023.paperChanges?.map(range=><p role="status" key={range.startMin}>
          {timeLabel(range.startMin)} – {range.endMin===1440?'midnight':timeLabel(range.endMin)}
          {range.kind==='assigned' ? ' · Save as '+statusLabel(status) : ' · This time will be unrecorded. Review before signing.'}
        </p>)}`],
]);
