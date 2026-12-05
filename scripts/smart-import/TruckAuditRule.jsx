'use client';
import React, {useState} from 'react';

export const statusNames = {verified:'Verified', missing:'Missing', review:'To review', notApplicable:'Does not apply'};

export default function TruckAuditRule({item, attachments, review, period, today, onAttach, onLink, onOpen, onOpenCandidate, onWallet, candidate, onReview, busy, writable, initialOpen=false}) {
  const [editing, setEditing] = useState(false);
  const [file, setFile] = useState(null);
  const [candidateId,setCandidateId] = useState('');
  const selectedCandidate=candidate?.originals.find(row=>row.id===candidateId);
  const [status,setStatus] = useState(review?.status || 'partial');
  const [sourceRef,setSourceRef] = useState(review?.sourceRef || '');
  const [note,setNote] = useState(review?.note || '');
  const [start,setStart] = useState(review?.periodStart || period.start);
  const [end,setEnd] = useState(review?.periodEnd || (today >= period.start && today < period.end ? today : period.end));
  const [checked,setChecked] = useState(false);
  const [error,setError] = useState('');
  const [inputKey, setInputKey] = useState(0);
  function selectSource(id) {
    setSourceRef(id);setChecked(false);
    const selected=attachments.find(entry=>entry.id===id);
    if(selected){setStart(selected.periodStart);setEnd(selected.periodEnd);}
  }
  async function upload() {
    if (!file) return;
    const result = await onAttach(file, start, end);
    if (result) { setInputKey(key => key + 1); setFile(null); if (result.id) setSourceRef(result.id); }
  }
  async function submit(event) {
    event.preventDefault();
    if (!start || !end || end < start) { setError('Check the first and last dates covered by this review.'); return; }
    if (status === 'verified' && (!checked || !attachments.some(a => a.id === sourceRef))) { setError('Open and check the source original, then confirm the review.'); return; }
    if (status !== 'verified' && !note.trim()) { setError('Describe what is missing or still needs verification.'); return; }
    const success = await onReview({status,sourceRef,periodStart:start,periodEnd:end,note:note.trim()});
    if (success) { setEditing(false); setError(''); setChecked(false); }
  }
  return <details className="rr-audit-rule" open={initialOpen || undefined}>
    <summary><span>{item.title}</span><span className={'rr-audit-status is-'+item.state}>{statusNames[item.state] || 'To review'}</span></summary>
    <div className="rr-audit-rule-body">
      <p><b>{item.reason}</b></p><p>{item.detail}</p>
      {candidate?.detail && <p><b>Found in RoadReady:</b> {candidate.detail}</p>}
      {candidate?.attributionNote && <p>{candidate.attributionNote}</p>}
      {Boolean(candidate?.walletNotes?.length) && <div><ul>{candidate.walletNotes.map(note=><li key={note}>{note}</li>)}</ul>{onWallet && <button type="button" onClick={onWallet}>Open Truck Wallet</button>}</div>}
      {item.retention && <p><b>Keep:</b> {item.retention}</p>}
      {item.sourceUrl && <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{item.sourceLabel || 'Official requirement'} ↗</a>}
      {(item.additionalSources || []).map(source=><a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer">{source.label} ↗</a>)}
      {review?.note && <p><b>Review note:</b> {review.note}</p>}
      {attachments.length > 0 && <ul className="rr-month-files">{attachments.map(a => <li key={a.id}><span>{a.name}</span><button type="button" onClick={() => onOpen(a)}>Open original</button></li>)}</ul>}
      {!editing && writable && item.state !== 'notApplicable' && <button type="button" onClick={() => {setEditing(true);setError('');}} disabled={busy}>Review evidence</button>}
      {editing && writable && <form className="rr-audit-evidence" onSubmit={submit}>
        <div className="rr-smart-fields"><label>First date covered<input required type="date" value={start} onChange={e=>{setStart(e.target.value);setChecked(false);}}/></label>
          <label>Last date covered<input required type="date" value={end} min={start} onChange={e=>{setEnd(e.target.value);setChecked(false);}}/></label></div>
        {Boolean(candidate?.originals.length) && <div>
          <label>Use a saved original<select value={candidateId} onChange={event=>setCandidateId(event.target.value)}>
            <option value="">Choose a source document</option>{candidate.originals.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
          {selectedCandidate && <><button type="button" onClick={()=>onOpenCandidate(selectedCandidate.document)}>Open source</button><button type="button" disabled={busy} onClick={async()=>{const result=await onLink(selectedCandidate.document,start,end);if(result?.id)setSourceRef(result.id);}}>Link original to this requirement</button></>}
        </div>}
        <label>{item.id==='dot-drug' ? 'Attach a non-sensitive program confirmation' : 'Attach original'}<input key={inputKey} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt,.xlsx,.zip" onChange={e=>setFile(e.target.files?.[0] || null)}/></label>
        <button type="button" disabled={busy || !file || !start || !end || end < start} onClick={upload}>Save original</button>
        <label>Review result<select value={status} onChange={e=>{setStatus(e.target.value);setChecked(false);setError('');}}>
          <option value="partial">Partially supported / needs review</option><option value="missing">Confirmed missing</option><option value="verified">Verified against original</option>
        </select></label>
        {!!attachments.length && <label>Evidence for this review<select value={sourceRef} onChange={e=>selectSource(e.target.value)}>
          <option value="">Select an original</option>{attachments.map(a=><option key={a.id} value={a.id}>{a.name} · {a.periodStart} to {a.periodEnd}</option>)}
        </select></label>}
        <label>Review note<textarea value={note} maxLength={1600} placeholder="What did you verify or what is still missing?" onChange={e=>setNote(e.target.value)}/></label>
        {status === 'verified' && <label className="rr-audit-check"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>I checked the original, the unit or driver, the dates and this requirement.</label>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="rr-smart-primary" disabled={busy}>Save review</button>
        <button type="button" disabled={busy} onClick={()=>setEditing(false)}>Cancel</button>
      </form>}
    </div>
  </details>;
}
