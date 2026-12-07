import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';

function install(path, changes) {
  let source=readFileSync(path,'utf8');
  for(const [before,after] of changes) {
    assert.equal(source.split(before).length,2,'Unexpected duty editor anchor: '+before.slice(0,90));
    source=source.replace(before,()=>after);
  }
  writeFileSync(path,source);
}

// Only the adjacent, entirely empty part of the driver's chosen interval
// qualifies. Keep the ordinary coverage guard active for every other minute.
const preview = '  return protectedDutyPreview(projected,resultFor(state,command,result,at,before,changes),day,at);';
install('source/src/modules/logbook/eventEditingV110.js',[
  ['previewLogbookEditorOverride(state,{day,id,patch={},expected,expectedRows},',
   'previewLogbookEditorOverride(state,{day,id,patch={},expected,expectedRows,confirmedExtension},'],
  [preview,`  const candidate=resultFor(state,command,result,at,before,changes);
  const clock=logbookClock(state,at);
  const owner=activeDutyDriver(state);
  if (candidate.ok && expectedRows && expected && day===state.activeDay && day<clock.day &&
      (!before.driverId || before.driverId===owner) &&
      before.status===after.status && ['OFF','SB','ON'].includes(before.status) &&
      before.startMin===after.startMin && after.endMin>before.endMin &&
      !projected.rows.some(row=>active(row) && row.id!==id &&
        row.startMin<after.endMin && row.endMin>before.startMin)) {
    const extension={day,id,driverId:owner,status:before.status,startMin:before.endMin,endMin:after.endMin};
    const confirmed=equal(confirmedExtension,extension);
    const checked=protectedDutyPreview(projected,candidate,day,at,confirmed ? extension : undefined);
    if (confirmed && checked.ok) return {...checked,extension};
    if (!confirmed && !checked.ok &&
        protectedDutyPreview(projected,candidate,day,at,extension).ok) return {...checked,extension};
    return checked;
  }
  if (confirmedExtension) return {ok:false,error:'The log changed. Review the extension again.'};
  return protectedDutyPreview(projected,candidate,day,at);`],
  ['const entry={kind,targetId:command.id||command.event.id,',
   'const entry={kind,...(result.extension ? {confirmedExtension:result.extension} : {}),targetId:command.id||command.event.id,'],
]);
install('source/src/app/App.jsx',[
  ['const command = {day:patch.day,id,patch:patch.patch,expected:patch.expected,expectedRows:patch.expectedRows};',
   'const command = {day:patch.day,id,patch:patch.patch,expected:patch.expected,expectedRows:patch.expectedRows,confirmedExtension:patch.confirmedExtension};'],
]);
const alert='{previewResultV11023?.ok===false && <p role="alert" className="editor-help-v110 motive-override-help-v11023 blocked">{previewResultV11023.error}</p>}';
install('source/src/modules/editor/EditEventSheet.jsx',[
  ['  const previewResultV11023 = rangeErrorV110',`  const [extensionConsent,setExtensionConsent]=useState(null);
  const consentKey=JSON.stringify([dayV110,event.id,status,start,end,logbookContext.activeDriverId]);
  const confirmedExtension=extensionConsent?.key===consentKey ? extensionConsent.range : undefined;
  useEffect(()=>setExtensionConsent(null),[consentKey]);
  const previewResultV11023 = rangeErrorV110`],
  ['expectedRows:initialRowsV11023},clockV110.at);','expectedRows:initialRowsV11023,confirmedExtension},clockV110.at);\n  const extension=previewResultV11023.extension;'],
  ['expectedRows:initialRowsV11023,patch});','expectedRows:initialRowsV11023,confirmedExtension,patch});'],
  [alert,`{extension ? <button type="button" aria-pressed={!!confirmedExtension}
          style={{display:'block',width:'100%',height:'auto',whiteSpace:'normal',textAlign:'left',padding:12,
            fontSize:16,lineHeight:1.4,fontWeight:700,borderRadius:12,border:'1px solid currentColor',
            color:confirmedExtension?'#096047':'#15469b',background:confirmedExtension?'#e6f8ef':'#edf4ff'}}
          onClick={()=>setExtensionConsent(confirmedExtension ? null : {key:consentKey,range:extension})}>
          {confirmedExtension ? '✓ Confirmed' : 'Confirm'} {statusLabel(extension.status)} · {timeLabel(extension.startMin)} – {extension.endMin===1440?'midnight':timeLabel(extension.endMin)}
          <span style={{display:'block',fontWeight:500,fontSize:14}}>{confirmedExtension ? 'Save changes to extend this entry.' : 'This time was unrecorded. Tap if your status continued.'}</span>
        </button> : ${alert.slice(1,-1)}}`],
]);
