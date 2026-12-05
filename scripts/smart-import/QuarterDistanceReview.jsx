'use client';
import React, {useEffect, useRef, useState} from 'react';
import {readOwnerOpsStoreV102, writeOwnerOpsStoreV102, OWNER_OPS_STORE_KEY_V102} from '../owneros/ownerOpsStoreV102.js';
import {quarterDistance, quarterDistanceFingerprint, quarterComparisonCsv} from './quarterDistance.js';

const accountKey = 'owner-op-account-data-owner-v1';
const format = value => value === null ? 'No reported value' : new Intl.NumberFormat('en-US', {maximumFractionDigits:6}).format(value) + ' mi';
const reasons = ['Investigating', 'Different drivers or periods', 'Vehicle movement outside this driver’s record', 'Missing source or coverage', 'Units, date boundary or source correction', 'Other documented explanation'];
function snapshot(report) {
  return {quarter:report.key, truck:report.truck, driverId:report.driverId, gatewayMiles:report.gatewayMiles,
    recordedMiles:report.recordedMiles, difference:report.difference, dailyEntries:report.days.filter(d=>d.miles !== null).length,
    matchedDates:report.matchedDays.length, matchedDifference:report.matchedDaysDifference, signedMatchedDates:report.signedMatchedDays.length, signedMatchedDifference:report.signedMatchedDifference, sourceIds:report.sourceIds, unassignedDays:report.unassignedDates.length, missingDays:report.missingDates.length};
}

export default function QuarterDistanceReview({report, owner, driverName, state}) {
  const [reason,setReason] = useState(reasons[0]), [reference,setReference] = useState(''), [note,setNote] = useState('');
  const [fingerprint,setFingerprint] = useState(''), [notice,setNotice] = useState(''), [busy,setBusy] = useState(false);
  const currentReport = useRef(report); currentReport.current=report;
  const [account] = useState(()=>typeof window === 'undefined' ? '' : localStorage.getItem(accountKey) || '');
  useEffect(()=>{
    let live=true; setFingerprint('');
    quarterDistanceFingerprint(report).then(hash=>{if(live)setFingerprint(hash);},()=>{if(live)setNotice('Could not verify the source snapshot. Reopen the comparison before saving a note.');});
    return ()=>{live=false;};
  },[report]);
  const [showEqual,setShowEqual]=useState(false);
  const logZones=[...new Set(report.days.map(day=>day.timezone).filter(Boolean))];
  const gatewayZones=[...new Set(report.gatewayRows.map(row=>row.timezone).filter(Boolean))];
  const gatewayOnly=report.dailyComparison.filter(day=>day.recordedMiles === null), logOnly=report.dailyComparison.filter(day=>day.gatewayMiles === null);
  const shownDays=showEqual ? report.dailyComparison : report.dailyComparison.filter(day=>day.difference !== 0);
  const notes = (owner.auditHistory || []).filter(row=>row.source === 'quarter_distance_review' && row.workspaceId === account && row.quarter === report.key && row.truck === report.truck && row.driverId === report.driverId);
  async function save() {
    if (busy || !reference.trim() || !note.trim() || !fingerprint || !report.truck || !report.driverId) return;
    setBusy(true); setNotice('');
    const expected=report;
    async function persist() {
      if ((localStorage.getItem(accountKey) || '') !== account || currentReport.current !== expected) throw Error('The selected account or comparison changed. Reopen the review.');
      const storedBefore=localStorage.getItem(OWNER_OPS_STORE_KEY_V102), latest=readOwnerOpsStoreV102();
      // Re-read persisted mileage inside the lock so an import from a second tab
      // cannot quietly validate a note about an earlier set of source records.
      const liveReport=quarterDistance({owner:latest,state,driverId:expected.driverId,truck:expected.truck,quarter:expected.key});
      if (await quarterDistanceFingerprint(liveReport) !== fingerprint || currentReport.current !== expected || (localStorage.getItem(accountKey) || '') !== account) throw Error('The source records changed. Review the updated comparison before saving.');
      const store=readOwnerOpsStoreV102();
      if (storedBefore !== localStorage.getItem(OWNER_OPS_STORE_KEY_V102)) throw Error('The mileage archive changed. Check the updated quarter and retry.');
      const entry={...snapshot(expected),id:crypto.randomUUID(),source:'quarter_distance_review',workspaceId:account,
        reason,reference:reference.trim(),note:note.trim(),sourceFingerprint:fingerprint,createdAt:Date.now()};
      writeOwnerOpsStoreV102({...store,auditHistory:[entry,...(store.auditHistory||[])]});
    }
    try {
      if(navigator.locks?.request) await navigator.locks.request('road-ready-quarter-mileage-note',persist); else await persist();
      setNotice('Review note saved to the audit history.'); setReference(''); setNote('');
    } catch (error) {setNotice(error.message || 'The review note could not be saved.');}
    finally {setBusy(false);}
  }
  function download() {
    const url=URL.createObjectURL(new Blob([quarterComparisonCsv(report,notes)], {type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url;
    link.download='roadready-comparison-'+report.key+'-'+report.truck.replace(/[^a-z0-9_-]/ig,'_')+'.csv';
    link.click(); setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  if (!report.truck || !report.driverId) return <p>Choose one truck and one driver to compare vehicle distance with the driver’s recorded miles.</p>;
  return <section aria-label="Quarterly mileage comparison">
    <h3>Gateway and logbook comparison</h3>
    <p>{driverName} · Truck {report.truck} · {report.key}</p>
    <dl><dt>Vehicle gateway · selected truck</dt><dd>{format(report.gatewayMiles)}</dd>
      <dt>Daily logbook · {driverName}</dt><dd>{format(report.recordedMiles)}</dd>
      <dt>Observed difference between available subtotals</dt><dd><b>{report.difference === null ? 'Waiting for both sources' : format(report.difference)}</b></dd></dl>
    <p><b>Partial source comparison.</b> This difference applies only to the imported segments and attributable reported log days. {report.days.filter(day=>day.miles !== null).length} dated log entries with reported mileage. Compare the same truck, drivers and dates. A vehicle can move while another driver is at the wheel. A matching total alone cannot establish full coverage.</p>
    {report.gatewayRows.length < report.rows.length ? <p>Other state-mile imports are shown in the table and excluded from the gateway comparison.</p> : null}
    {report.dailyComparison.length ? <section aria-label="Matched dates">
      <h4>Matched dates</h4>
      <p><b>{report.matchedDays.length} days with both values · {format(report.matchedDaysDifference)} net difference</b></p>
      <p>Within those matches, {report.signedMatchedDays.length} explicit daily values agree with a signed mileage snapshot{report.signedMatchedDays.length ? ' · '+format(report.signedMatchedDifference)+' net' : ''}.</p>
      <p>{gatewayOnly.length} vehicle dates without matching driver mileage · {logOnly.length} driver dates without dated gateway mileage. Dates are used as supplied. Gateway timezone: {gatewayZones.join(', ') || 'unconfirmed'}. Logbook timezone: {logZones.join(', ') || 'unconfirmed'}. Confirm the source day boundaries before interpreting individual differences.</p>
      <details><summary>Compare daily differences</summary><label><input type="checkbox" checked={showEqual} onChange={e=>setShowEqual(e.target.checked)}/> Show matching distances too</label>
        {shownDays.length ? <ul>{shownDays.map(day=><li key={day.date}><b>{day.date}</b> · gateway {format(day.gatewayMiles)} · logbook {format(day.recordedMiles)}{day.difference === null ? '' : ' · difference '+format(day.difference)}</li>)}</ul> : <p>All available pairs have the same distance.</p>}
      </details>
    </section> : report.gatewayRows.length ? <p>There are no dated gateway segments to compare for this selection. A quarterly state summary supplies period totals.</p> : null}
    {report.periods.length ? <details><summary>Gateway report periods ({report.periods.length})</summary><p>{report.periods.join(' · ')}</p></details> : null}
    {report.days.length ? <details><summary>Daily mileage entries ({report.days.length})</summary><ul>{report.days.map(day=><li key={day.date}>{day.date} · {day.conflict ? 'Source values disagree or are invalid' : format(day.miles)}{day.needsRecertification ? ' · recorded log flagged for recertification' : ''}</li>)}</ul></details> : null}
    {report.unassignedDates.length ? <details><summary>{report.unassignedDates.length} saved days without a single confirmed truck</summary><p>{report.unassignedDates.join(' · ')}</p></details> : null}
    {report.missingDates.length ? <p>{report.missingDates.length} saved days for this truck have no reported mileage value.</p> : null}
    {report.disputedDates.length ? <p role="alert">{report.disputedDates.length} daily records need source review.</p> : null}
    {report.conflicts.length || report.invalidRows.length ? <p role="alert">Imported mileage has source issues. These figures are partial.</p> : null}
    {!report.quarterEnded ? <p>This quarter is still open or in the future.</p> : null}
    <button type="button" onClick={download}>Download comparison and notes</button>
    <details><summary>Document a quarterly review{notes.length ? ' ('+notes.length+')' : ''}</summary>
      {notes.map(row=><section key={row.id}><b>{row.reason}</b><p>{new Date(row.createdAt).toLocaleDateString('en-US')} · {row.reference}</p><p>{row.note}</p><small>{fingerprint && row.sourceFingerprint !== fingerprint ? 'Sources have changed since this note. ' : ''}Recorded difference at review: {format(row.difference ?? null)}</small></section>)}
      <p>Keep an explanation with its supporting source. The recorded miles and the imported vehicle report keep their original values.</p>
      <div className="rr-smart-fields">
        <label>Review reason<select value={reason} onChange={e=>setReason(e.target.value)}>{reasons.map(v=><option key={v}>{v}</option>)}</select></label>
        <label>Source reference<input maxLength={400} value={reference} onChange={e=>setReference(e.target.value)} placeholder="Report name, trip or dated odometer record"/></label>
        <label>Explanation<textarea maxLength={2500} rows={3} value={note} onChange={e=>setNote(e.target.value)}/></label>
      </div>
      <button type="button" onClick={save} disabled={busy || !fingerprint || !reference.trim() || !note.trim()}>Save review note</button>
      {notice?<p role="status">{notice}</p>:null}
    </details>
  </section>;
}
