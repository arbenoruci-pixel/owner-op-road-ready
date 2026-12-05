import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import {isRecordedDutyRow} from '../../core/timeline/coverageGuard.js';
import {timeLabel} from '../../shared/utils/time.js';
import {getSharedDutyBoundaries, previewSharedDutyBoundary} from './sharedDutyBoundary.js';

const names = {SB:'Sleeper', OFF:'Off Duty', ON:'On Duty', D:'Driving'};
const clockText = minute => String(Math.floor(minute / 60)).padStart(2,'0') + ':' +
  String(minute % 60).padStart(2,'0');

function civilTime(day, minute) {
  if (minute !== 1440) return {day, time:clockText(minute)};
  const next = new Date(day + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate()+1);
  return {day:next.toISOString().slice(0,10),time:'00:00'};
}
function getMinute(input) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input)) return NaN;
  const [hour,minute]=input.split(':').map(Number);
  return hour*60+minute;
}
const formatDay = day => new Intl.DateTimeFormat('en-US',{
  timeZone:'UTC', month:'short', day:'numeric'
}).format(new Date(day+'T12:00:00Z'));

function selectedBoundary(boundaries, row) {
  if (!row) return null;
  const start = boundaries.find(b => b.minute === row.startMin && b.rightStatus === row.status);
  if (start) return {boundary:start, edge:'start'};
  const end = boundaries.find(b => b.minute === row.endMin && b.leftStatus === row.status);
  return end ? {boundary:end, edge:'end'} : null;
}

export default function SharedBoundaryPanel({state, enabled, onCommit, children}) {
  const dialog = useRef(null), opener = useRef(null);
  const titleId = useId();
  const [draft,setDraft]=useState(null);
  const [commitError,setCommitError]=useState('');
  const day=state.activeDay, driver=state.activeDriverId;
  const boundaries=useMemo(()=>enabled && onCommit ? getSharedDutyBoundaries(state,day) : [],[enabled,onCommit,state,day]);
  const stored=state.eventsByDay?.[day];
  const focusedRow=Array.isArray(stored) && stored.find(row=>isRecordedDutyRow(row) && row.id===state.selectedEventId);
  const selected=selectedBoundary(boundaries,focusedRow);
  const open=Boolean(draft && enabled && draft.viewDay===day && draft.driver===driver);
  useEffect(()=>{
    if (!open) return;
    const el=dialog.current;
    if (!el) return;
    el.showModal();
    return ()=>{
      el.close();
      if (opener.current?.isConnected) opener.current.focus();
    };
  },[open]);
  useEffect(()=>{
    if (draft && !open) setDraft(null);
  },[open,draft]);
  function choose(b,minute=b.minute) {
    if (!open) opener.current=document.activeElement;
    setCommitError('');
    const target=civilTime(b.day,minute);
    setDraft({boundary:b,viewDay:day,driver,day:target.day,time:target.time});
  }
  function update(field,value) {
    setCommitError('');
    setDraft(current=>({...current,[field]:value}));
  }
  const command=open ? {boundary:draft.boundary,targetDay:draft.day,targetMinute:getMinute(draft.time)} : null;
  const preview=command && previewSharedDutyBoundary(state,command);
  const pending=preview?.ok && preview.changed;
  const save=e=>{
    e.preventDefault();
    if (!pending) return;
    const result=onCommit(command);
    if (result?.ok) setDraft(null);
    else setCommitError(result?.error || 'This change could not be saved. Reopen the timeline and try again.');
  };

  return <>
    {children({sharedBoundaries:boundaries,onSharedMove:choose})}
    {selected && <button className="rr-boundary-open" type="button" onClick={()=>choose(selected.boundary)}>
      Edit {names[focusedRow.status]} {selected.edge} · {timeLabel(selected.boundary.minute)}
    </button>}
    {open && <dialog ref={dialog} aria-labelledby={titleId} className="rr-boundary-dialog" onCancel={e=>{e.preventDefault();setDraft(null);}}>
      <form onSubmit={save}>
        <h2 id={titleId}>
          <span><b>{names[draft.boundary.leftStatus]}</b> ends</span>
          <span><b>{names[draft.boundary.rightStatus]}</b> starts</span>
        </h2>
        <div className="rr-boundary-times">
          <label>Time<input type="time" value={draft.time} step="60" required
            onChange={e=>update('time',e.target.value)} /></label>
          {draft.boundary.minDay!==draft.boundary.maxDay &&
            <label>Date<input type="date" value={draft.day} min={draft.boundary.minDay} max={draft.boundary.maxDay}
              required onChange={e=>update('day',e.target.value)} /></label>}
        </div>
        {preview?.changedDays?.length>1 && <p>Updates {preview.changedDays.map(formatDay).join(' and ')}.</p>}
        {preview?.changedDays?.some(date=>state.signatureByDay?.[date]?.signed) && <p>Review and sign the affected days again.</p>}
        {(!preview?.ok || commitError) && <p role="alert">{commitError || preview?.error}</p>}
        <div className="rr-boundary-actions"><button type="button" onClick={()=>setDraft(null)}>Cancel</button>
          <button type="submit" disabled={!pending}>Save</button></div>
      </form>
    </dialog>}
  </>;
}
