'use client';
import React, {useMemo, useRef, useState} from 'react';
import {runOfficerSimulation} from './officerSimulation.js';
import MileageEvidenceCorrection, {useMileageCorrections} from './MileageEvidenceCorrection.jsx';
import {auditTruckKey} from './truckAuditInventory.js';
import {auditAccountId} from './truckAuditData.js';
import './officerSimulation.css';

const miles = value => Number.isFinite(value)
  ? new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 6}).format(value) + ' mi' : 'No value';
const minute = value => Number.isInteger(value) && value >= 0 && value <= 1440
  ? String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0') : '—';
const statusName = {OFF:'Off duty', SB:'Sleeper berth', D:'Driving', ON:'On duty'};
const dateLabel = day => day && /^\d{4}-\d{2}-\d{2}$/.test(day)
  ? new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric', timeZone:'UTC'}).format(new Date(day+'T12:00:00Z')) : '';

function savedRules(key,account) {
  try {
    if(auditAccountId()===account) {
      const value=JSON.parse(window.localStorage.getItem(key) || '{}');
      return {standard:value?.standard===true,cycle:['60/7','70/8'].includes(value?.cycle)?value.cycle:''};
    }
  } catch {}
  return {standard:false,cycle:''};
}

function DaySource({state, driverId, truck, date, today, onOpenExistingDay, signedFindingId}) {
  const active = state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  const book = active === driverId ? state : state.teamLogbooksByDriverId?.[driverId];
  const signature = book?.signatureByDay?.[date];
  const snapshot = signature?.signed === true ? signature.certifiedContent : null;
  const unit = auditTruckKey(snapshot?.form?.truck || snapshot?.dayForm?.truck || signature?.certificationContext?.form?.truck);
  const events = unit === truck && Array.isArray(snapshot?.events) ? snapshot.events.filter(row=>row && typeof row==='object') : [];
  const currentUnit = auditTruckKey(book?.formByDay?.[date]?.truck);
  const savedDay = book?.eventsByDay?.[date];
  const canOpen = onOpenExistingDay && driverId === active && date < today && Array.isArray(savedDay) && savedDay.length > 0
    && (unit === truck || currentUnit === truck) && (!currentUnit || currentUnit === truck) && (!unit || unit === truck);
  return <div className="rr-officer-source">
    {events.length > 0 ? <details><summary>Saved duty entries · {events.length}</summary>
      <p>{dateLabel(date)} · Truck {truck}{snapshot.homeTimezone ? ' · '+snapshot.homeTimezone : ''}</p>
      <ul>{events.map((event,index)=><li key={index}><b>{minute(event.startMin)}–{minute(event.endMin)}</b> · {statusName[event.status] || event.status || 'No duty status'}</li>)}</ul>
    </details> : <p>A duty timeline tied to this truck and date is unavailable here.</p>}
    {canOpen ? <button type="button" onClick={()=>onOpenExistingDay(date,driverId,signedFindingId)}>Open existing logbook day</button> : null}
  </div>;
}

function HosFinding({finding, scope, onReviewRecord}) {
  const recordReview = finding.code === 'records';
  const gaps = finding.gaps || [];
  return <details className={'rr-officer-finding is-'+finding.severity}>
    <summary><span>
      <small>{dateLabel(finding.date) || 'Quarter coverage'}</small>
      <strong>{finding.title}</strong>
      {gaps.length > 0 && <small>{minute(gaps[0].startMin)}–{minute(gaps[0].endMin)}
        {gaps.length > 1 && ' + ' + (gaps.length - 1) + ' more'}</small>}
    </span></summary>
    <p>{finding.detail}</p>
    {!recordReview && Number.isInteger(finding.startMin) && <p>Duty time {minute(finding.startMin)}{Number.isInteger(finding.endMin) ? '–'+minute(finding.endMin) : ''}</p>}
    {finding.sourceUrl && <a href={finding.sourceUrl} target="_blank" rel="noopener noreferrer">{finding.rule || 'Open regulation'} ↗</a>}
    {finding.date && <DaySource {...scope} date={finding.date} signedFindingId={recordReview ? finding.id : undefined}/>}
    <button type="button" onClick={onReviewRecord}>Review duty-record evidence</button>
  </details>;
}

function MileReview({account,owner,state,distance,driverName,onImport,documents,gateway,onRefresh,scope}) {
  const [selected,setSelected]=useState('');
  const sourceReady=gateway.status==='ready';
  const corrections=useMileageCorrections(account,distance,state,sourceReady);
  const rows=Object.values(corrections.dates || {}).map(review=>{
    const {date,driverMiles,vehicleMiles,difference,team}=review;
    const statuses=[review.driverStatus,review.vehicleStatus];
    const detail=team?.status==='verified'
      ? 'Verified team '+miles(team.teamMiles)+' · Vehicle '+miles(vehicleMiles)
      : team ? 'Team driving · Individual mileage needs verification'
      : 'Driver '+miles(driverMiles)+' · Vehicle '+miles(vehicleMiles);
    return {date,difference,detail,team,statuses,disputed:review.driverDisputed || review.vehicleDisputed};
  });
  const compare=(a,b)=>Math.abs(b.difference || 0)-Math.abs(a.difference || 0) || a.date.localeCompare(b.date);
  const needsReview=rows.filter(r=>r.disputed || r.team?.status==='review' || r.team?.gatewayDayAligned===false || r.difference==null || r.difference!==0 || r.statuses.includes('stale') || r.statuses.includes('reopened')).sort(compare);
  const pendingDates=new Set(needsReview.map(row=>row.date));
  const matched=rows.filter(row=>!pendingDates.has(row.date));
  function dayCard(row) {
    const team=row.team;
    const labels=[];
    if(row.team?.status==='verified' && row.team.gatewayDayAligned===false)labels.push('Check timezone and day boundary');
    if(row.disputed)labels.push('Source totals need review');
    if(row.statuses.includes('stale')) labels.push('Evidence changed');
    if(row.statuses.includes('reopened')) labels.push('Reopened');
    if(row.statuses.includes('active')) labels.push('Audit correction');
    return <li key={row.date}><button className="rr-officer-mile-row" type="button" aria-expanded={selected===row.date} onClick={()=>setSelected(selected===row.date?'':row.date)}>
      <span><strong>{dateLabel(row.date)}</strong><small>{row.detail}</small>{labels.length>0 && <small>{labels.join(' · ')}</small>}</span>
      <b>{row.difference==null ? 'Check sources' : (row.difference>0?'+':'')+miles(row.difference)}</b>
    </button>{selected===row.date && <div className="rr-officer-source">
      {team && <><p>{team.reason}</p>{team.status==='verified' && <ul>{team.members.map(m=><li key={m.driverId}>{m.name || m.driverId} · {miles(m.miles)}</li>)}</ul>}</>}
      <DaySource {...scope} date={row.date}/>
      <MileageEvidenceCorrection key={row.date} accountId={account} report={distance} {...{state,owner,driverName,sourceReady,documents}} initialDate={row.date}/>
    </div>}</li>;
  }
  return <details className="rr-officer-panel">
    <summary><strong>Mileage evidence</strong><span>{!sourceReady ? (gateway.status==='loading'?'Checking reports':'Evidence unavailable') : corrections.ready ? needsReview.length+' to review' : corrections.error?'Review unavailable':'Checking corrections'}</span></summary>
    {gateway.status==='loading' && <p role="status">Checking saved gateway originals…</p>}
    {gateway.warnings?.length>0 && <div role="status">{gateway.warnings.map(warning=><p key={warning}>{warning}</p>)}</div>}
    {['partial','unavailable'].includes(gateway.status) && <div><p>Gateway evidence is incomplete. Restore access to verify mileage and saved corrections.</p><button type="button" onClick={onRefresh}>Retry gateway sources</button></div>}
    {gateway.sources?.length>0 && <details><summary>Saved gateway sources ({gateway.sources.length})</summary><ul>{gateway.sources.map((source,index)=><li key={source.id || index}>{source.name || source.fileName || source.original_file_name || source.title || 'Gateway report'}</li>)}</ul></details>}
    <p>Differences compare the vehicle with the driver, or with both drivers when their signed miles can be verified.</p>
    {corrections.error && <p role="alert">{corrections.error}</p>}
    {sourceReady && !corrections.ready && !corrections.error && <p role="status">Checking saved mileage corrections…</p>}
    {corrections.ready && <>
      {needsReview.length>0 && <ul className="rr-officer-mile-list">{needsReview.map(dayCard)}</ul>}
      {matched.length>0 && <details><summary>Matching dates ({matched.length})</summary><ul className="rr-officer-mile-list">{matched.map(dayCard)}</ul></details>}
      {!rows.length && <p>{distance.gatewayRows.length ? 'This gateway report has no daily movement detail for comparison.' : 'No dated gateway records for this truck and quarter.'}</p>}
      {!rows.length && distance.days?.length>0 && <MileageEvidenceCorrection accountId={account} report={distance} {...{state,owner,driverName,sourceReady,documents}}/>}
    </>}
    <button type="button" onClick={onImport}>Import gateway report</button>
  </details>;
}

export default function OfficerSimulationScreen({account,state,truck,driverId,driverName,quarter,today,report,distance,archiveStatus,renderRule,onOpenExistingDay,owner,profile,onImport,profileControl,onRefresh,gateway,documents}) {
  const rulesKey='rr-officer-operation-v1:'+JSON.stringify([account,truck,driverId,quarter]);
  const [rules,setRules]=useState(()=>savedRules(rulesKey,account));
  const [rulesNotice,setRulesNotice]=useState('');
  const {standard,cycle}=rules;
  function changeRules(patch) {
    if(auditAccountId()!==account)return;
    const next={...rules,...patch};
    setRules(next);
    try {
      if(next.standard || next.cycle) window.localStorage.setItem(rulesKey,JSON.stringify(next));
      else window.localStorage.removeItem(rulesKey);
      setRulesNotice('Operating rules saved for this selection on this device.');
    } catch {setRulesNotice('Operating rules apply to this view. Device storage is unavailable.');}
  }
  const [revision,setRevision]=useState(0);
  const [selectedRule,setSelectedRule]=useState('');
  const documentPanel=useRef(null);
  function reviewRecords() {
    setSelectedRule('dot-rods');
    if(documentPanel.current) {
      documentPanel.current.open=true;
      documentPanel.current.scrollIntoView({block:'start'});
    }
  }
  const standardRulesConfirmed=standard && profile?.dot!==false;
  const result=useMemo(()=>runOfficerSimulation({state,truck,driverId,quarter,today,standardRulesConfirmed,cycle}),[state,truck,driverId,quarter,today,standardRulesConfirmed,cycle,revision]);
  const violations=result.findings.filter(f=>f.severity==='violation');
  const reviews=result.findings.filter(f=>f.severity==='review');
  const requirements=report.groups.find(g=>g.id==='dot')?.items || [];
  const pending=requirements.filter(r=>r.state==='missing' || r.state==='review');
  const currentRule=requirements.find(r=>r.id===selectedRule);
  const scope={state,truck,driverId,today,onOpenExistingDay};
  const uncovered=result.coverage.missingDates;
  const ruleList=(items)=>items.map(item=><li key={item.id}><button type="button" onClick={()=>setSelectedRule(item.id)}>
    <strong>{item.title}</strong><small>{item.state==='missing'?'Confirmed missing':item.expected===null?'Confirm applicability':item.state==='review'?'Needs evidence':item.state==='verified'?'Verified':'Does not apply'}</small>
  </button></li>);

  return <section className="rr-officer-report" aria-label="Quarterly simulation results">
    <div className="rr-officer-summary" aria-live="polite">
      <div><small>{quarter} · Truck {truck} · {driverName}</small><h2>{violations.length ? violations.length+' HOS '+(violations.length===1?'violation':'violations')+' detected' : !result.checkedDays ? 'No verified duty days to check' : reviews.length ? 'HOS findings need review' : 'No confirmed HOS violations in checked records'}</h2>
        <p>{result.checkedDays} checked {result.checkedDays===1?'day':'days'} · {result.calendarDays} elapsed {result.calendarDays===1?'day':'days'} in the selected quarter.{uncovered.length ? ' '+uncovered.length+' dates lack an attributable record.' : ''}</p>
      </div>
      <button type="button" onClick={()=>{setRevision(n=>n+1);onRefresh();}}>Recheck quarter</button>
      {revision>0 && <p role="status">Rechecked saved duty records.</p>}
    </div>
    <div className="rr-officer-settings">
      <label><input type="checkbox" checked={standardRulesConfirmed} disabled={profile?.dot===false} onChange={e=>changeRules({standard:e.target.checked})}/><span>Standard interstate property-carrier rules applied throughout these dates. Qualifying split-sleeper periods are included. No other exceptions applied.</span></label>
      {profile?.dot===false && <p>Federal DOT applicability is marked outside scope. Review that setting under DOT documents if needed.</p>}
      <label className="rr-officer-cycle">Driver’s cycle<select value={cycle} onChange={e=>changeRules({cycle:e.target.value})}><option value="">Unconfirmed</option><option value="60/7">60 hours / 7 days</option><option value="70/8">70 hours / 8 days</option></select></label>
      {rulesNotice && <small role="status">{rulesNotice}</small>}
    </div>
    {violations.length>0 && <section className="rr-smart-review"><h2>Violations to review</h2>
      {violations.map(f=><HosFinding key={f.id} finding={f} scope={scope} onReviewRecord={reviewRecords}/>)}
    </section>}
    <details className="rr-officer-panel" open={reviews.length>0 && reviews.length<=3 || undefined}>
      <summary><strong>HOS findings needing evidence</strong><span>{reviews.length}</span></summary>
      {reviews.length ? reviews.map(f=><HosFinding key={f.id} finding={f} scope={scope} onReviewRecord={reviewRecords}/>) : <p>No additional HOS findings in available records.</p>}
    </details>
    <details className="rr-officer-panel"><summary><strong>Coverage and rule limits</strong><span>{result.coverage.signedDays} signed days</span></summary>
      <p>{dateLabel(result.period.start)} – {dateLabel(result.period.end)}. Only supported driver dates and duty entries can establish a finding.</p>
      {result.limits?.length>0 && <ul>{result.limits.map(line=><li key={line}>{line}</li>)}</ul>}
      {uncovered.length>0 && <details><summary>Dates without attributable signed coverage ({uncovered.length})</summary><p>{uncovered.join(' · ')}</p></details>}
    </details>
    <details className="rr-officer-panel" ref={documentPanel}><summary><strong>DOT documents</strong><span>{archiveStatus==='loaded'?pending.length+' to review':'Records unavailable'}</span></summary>
      {archiveStatus==='loaded' ? <>
        {profileControl}
        {currentRule ? <div><button type="button" onClick={()=>setSelectedRule('')}>‹ All DOT documents</button>{renderRule(currentRule,true)}</div> : <>
          {pending.length ? <ul className="rr-officer-rule-list">{ruleList(pending)}</ul> : <p>No pending document reviews for the saved applicability.</p>}
          {requirements.length>pending.length && <details><summary>Reviewed requirements</summary><ul className="rr-officer-rule-list">{ruleList(requirements.filter(item=>!pending.includes(item)))}</ul></details>}
        </>}
      </> : <p>Restore access to the audit archive and recheck this quarter to review documents.</p>}
    </details>
    <MileReview {...{account,owner,state,distance,driverName,onImport,gateway,documents,onRefresh,scope}}/>
  </section>;
}
