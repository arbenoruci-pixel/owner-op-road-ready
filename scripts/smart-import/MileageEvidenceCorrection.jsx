'use client';
import React, {useEffect,useRef,useState} from 'react';
import {readOwnerOpsStoreV102} from '../owneros/ownerOpsStoreV102.js';
import {auditAccountId, openTruckAuditEvidence, TRUCK_AUDIT_EVENT} from './truckAuditData.js';
import {quarterDistance} from './quarterDistance.js';
import {quarterTeamMileage} from './officerTeamMileage.js';
import {readOfficerGatewayQuarter,withOfficerGatewayRows} from './officerGatewayQuarter.js';
import {correctionScope,mileageSourceDays,projectMileageDays,quarterMileageAdjustmentTotals,readMileageCorrections,saveMileageCorrection} from './officerMileage.js';

const fmt=value=>value==null?'No dated value':new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(value)+' mi';
const statusLabels={active:'Evidence-backed adjustment',stale:'Recheck source',reopened:'Reopened',original:'Source value'};
const blank={ready:false,dates:{},records:[],error:''};
function missingSourceDay(date) {
  return {date,recordedMiles:null,gatewayMiles:null,team:null,fingerprint:'',driverDisputed:true,vehicleDisputed:true};
}
export function useMileageCorrections(accountId, report, state, sourceReady=true) {
  const [view,setView]=useState(blank);
  useEffect(()=>{
    if(!accountId || !report?.truck || !report?.driverId || !sourceReady){setView(blank);return;}
    let live=true, seq=0;
    async function refresh(){
      const id=++seq;
      try {
        if(auditAccountId()!==accountId)throw Error('Sign in to this audit account.');
        const [days,records]=await Promise.all([
          mileageSourceDays(report,quarterTeamMileage({state,report}).days),
          readMileageCorrections(correctionScope(accountId,report))
        ]);
        for(const record of records) if(!days[record.date])days[record.date]=missingSourceDay(record.date);
        if(live && id===seq && auditAccountId()===accountId)setView({ready:true,dates:projectMileageDays(days,records),records,error:'',report,state,accountId});
      } catch(e){if(live && id===seq)setView({...blank,report,state,accountId,error:e.message || 'Could not read the mileage review.'});}
    }
    refresh();
    const events=[TRUCK_AUDIT_EVENT,'storage','focus','pageshow'];
    events.forEach(e=>window.addEventListener(e,refresh));
    return ()=>{live=false;events.forEach(e=>window.removeEventListener(e,refresh));};
  },[accountId,report,state,sourceReady]);
  return sourceReady && accountId && accountId===auditAccountId() && view.accountId===accountId && view.report===report && view.state===state ? view : blank;
}

export default function MileageEvidenceCorrection({accountId,report,state,driverName,documents=[],initialDate='',sourceReady=true}) {
  const {ready,dates,records,error}=useMileageCorrections(accountId,report,state,sourceReady);
  const [selected,setSelected]=useState(initialDate),[target,setTarget]=useState('driver');
  const [revised,setRevised]=useState(''),[reason,setReason]=useState(''),[refText,setRefText]=useState(''),[confirmed,setConfirmed]=useState(false);
  const [file,setFile]=useState(null),[docId,setDocId]=useState(''),[fileKey,setFileKey]=useState(0);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const allowedDocs=documents.filter(doc=>doc?.client_document_id && !(doc.workspaceId && doc.workspaceId!==accountId || doc.accountId && doc.accountId!==accountId));
  const choices=Object.keys(dates).sort((a,b)=>{
    const priority=date=>dates[date].difference===0 ? 2 : dates[date].difference==null ? 1 : 0;
    return priority(a)-priority(b) || a.localeCompare(b);
  });
  const date=selected || choices[0] || '', day=dates[date], previous=day?.[target+'Record'];
  const scope=correctionScope(accountId,report);
  const scopeKey=JSON.stringify(scope), formKey=JSON.stringify([scopeKey,date,target]);
  const current=useRef();current.current={scopeKey,formKey,state,sourceReady,report};
  const [draftFor,setDraftFor]=useState(formKey);
  const clear=()=>{setRevised('');setFile(null);setDocId('');setFileKey(k=>k+1);setReason('');setRefText('');setConfirmed(false);};
  useEffect(()=>{clear();setNotice('');setDraftFor(formKey);},[formKey]);
  useEffect(()=>()=>{current.current=null;},[]);
  const totals=quarterMileageAdjustmentTotals(dates);
  const sourceDoc=allowedDocs.find(d=>d.client_document_id===docId);
  const base=target==='driver' ? day?.recordedMiles : day?.gatewayMiles;
  const disputed=target==='driver' ? day?.driverDisputed : day?.vehicleDisputed;
  const eligible=ready && day && day.fingerprint && base!=null && !disputed;
  async function save(action){
    if(busy || draftFor!==formKey || !day || !sourceReady)return;
    const expected=day.fingerprint, expectedId=previous?.id || '';
    const isCurrent=()=>current.current?.formKey===formKey && current.current?.sourceReady && auditAccountId()===accountId;
    if(!isCurrent())return;
    setBusy(true);setNotice('');
    try {
      await saveMileageCorrection({scope,date,target,action,reason:action==='reopen' ? 'Owner reopened this mileage review.' : reason,reference:refText,
        fingerprint:expected,expectedId,file,document:sourceDoc,revisedMiles:revised,evidenceConfirmed:confirmed,isCurrent,
        currentDay:async()=>{
          if(!isCurrent())throw Error('The selection changed. Reopen this date.');
          let owner=readOwnerOpsStoreV102();
          // The simulator can include independently retained originals that the
          // driver has yet to import. Verify those originals before committing.
          if(current.current.report.gatewayRows.some(row=>row.officerGatewaySourceId) || current.current.report.officerGatewayChecked===true){
            const archive=await readOfficerGatewayQuarter({accountId,truck:report.truck,quarter:report.key});
            if(archive.status!=='ready')throw Error('The original gateway reports could not all be verified. Retry before saving.');
            owner=withOfficerGatewayRows(readOwnerOpsStoreV102(),archive.rows);
          }
          if(!isCurrent())throw Error('The selection changed. Reopen this date.');
          const latestState=current.current.state;
          const next=quarterDistance({owner,state:latestState,driverId:report.driverId,truck:report.truck,quarter:report.key});
          return (await mileageSourceDays(next,quarterTeamMileage({state:latestState,report:next}).days))[date];
        }});
      if(isCurrent()){clear();setNotice(action==='adjust'?'Saved the reviewed miles and original evidence.':'Reopened. The source value is shown again.');}
    } catch(e) {if(isCurrent())setNotice(e.message || 'The review could not be saved.');}
    finally{if(current.current)setBusy(false);}
  }
  async function original(row){
    try{await openTruckAuditEvidence({accountId,id:row.sourceRef});}
    catch(e){setNotice(e.message || 'This original is unavailable on this device.');}
  }
  return <section className="rr-smart-review" aria-label="Evidence-backed mileage adjustments">
    <h3>Review actual miles</h3>
    {!sourceReady?<p role="status">Waiting for the original gateway records. Retry the audit before changing reviewed miles.</p>
      :!ready?<p role="status">{error || 'Reading the saved mileage evidence…'}</p>
      :!choices.length?<p>Open or import a dated mileage source for this truck and driver to review a distance.</p>
      :<>
        {(totals.driver.count>0 || totals.vehicle.count>0) && <p>Net audit adjustments for {report.key} · personal: {fmt(totals.driver.adjustment)} ({totals.driver.count} days) · vehicle: {fmt(totals.vehicle.adjustment)} ({totals.vehicle.count} days).</p>}
        <label>Review date<select value={date} disabled={busy} onChange={e=>setSelected(e.target.value)}>{!dates[date] && date && <option value={date}>{date}</option>}{choices.map(d=><option key={d}>{d}</option>)}</select></label>
        {day && <>
          <p>{driverName || report.driverId} · Truck {report.truck} · {report.key}</p>
          <dl>
            <dt>Driver source miles</dt><dd>{fmt(day.recordedMiles)}</dd>
            <dt>Vehicle gateway source miles</dt><dd>{fmt(day.gatewayMiles)}</dd>
            {day.team && <><dt>Signed team miles</dt><dd>{day.team.status==='verified' ? fmt(day.team.teamMiles) : 'Team records need review'}</dd></>}
            {day.driverStatus!=='original' && <><dt>Driver audit miles · {statusLabels[day.driverStatus]}</dt><dd>{fmt(day.driverMiles)}</dd></>}
            {day.vehicleStatus!=='original' && <><dt>Vehicle audit miles · {statusLabels[day.vehicleStatus]}</dt><dd>{fmt(day.vehicleMiles)}</dd></>}
            <dt>Difference in the reviewed comparison</dt><dd>{day.difference==null?'Waiting for comparable sources':fmt(day.difference)}</dd>
          </dl>
          {day.team && <p>A personal correction applies to that driver. Team mileage uses the independently checked signed records of both drivers.</p>}
          <details><summary>Adjust reviewed miles</summary>
            <p>Enter the dated total shown in your evidence. This adjustment is saved in the audit copy. A change to a certified log day requires the normal driver correction and certification workflow.</p>
            <div className="rr-smart-fields">
              <label>Record to review<select value={target} disabled={busy} onChange={e=>setTarget(e.target.value)}><option value="driver">Personal miles · {driverName || report.driverId}</option><option value="vehicle">All vehicle miles · Truck {report.truck}</option></select></label>
              {eligible ? <>
                <label>Documented total in miles<input type="text" inputMode="decimal" maxLength={18} value={revised} onChange={e=>setRevised(e.target.value)} placeholder="Enter the source value"/></label>
                {allowedDocs.length>0 && <label>Saved original<select value={docId} onChange={e=>{setDocId(e.target.value);setFile(null);setFileKey(k=>k+1);}}><option value="">Choose a saved file or attach below</option>{allowedDocs.map(doc=><option key={doc.client_document_id} value={doc.client_document_id}>{doc.original_file_name || doc.title || doc.client_document_id}</option>)}</select></label>}
                <label>Attach source original<input key={fileKey} type="file" onChange={e=>{setFile(e.target.files[0] || null);setDocId('');}}/></label>
                <label>Source reference<input maxLength={400} value={refText} onChange={e=>setRefText(e.target.value)} placeholder="Page, trip, or odometer readings"/></label>
                <label>Why the number changed<textarea rows={2} maxLength={1800} value={reason} onChange={e=>setReason(e.target.value)}/></label>
                <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{target==='driver'?'I verified the original identifies this driver’s own miles for this truck and date.':'I verified the original gives the entire truck’s miles for this date.'}</label>
                <button type="button" disabled={busy || !confirmed || !revised.trim() || !(file || sourceDoc) || !refText.trim() || !reason.trim()} onClick={()=>save('adjust')}>Save audit adjustment</button>
              </> : <p>Import or resolve the dated source value before adjusting this record.</p>}
              {previous?.action==='adjust' && <button type="button" disabled={busy} onClick={()=>save('reopen')}>Reopen this adjustment</button>}
            </div>
          </details>
          {records.some(r=>r.date===date) && <details><summary>Adjustment history</summary><ul>{records.filter(r=>r.date===date).map(r=><li key={r.id}>
            <b>{r.target==='driver'?'Driver miles':'Vehicle miles'} · {r.action==='adjust'?fmt(r.beforeMiles)+' → '+fmt(r.revisedMiles):'Reopened'}</b>
            <p>{r.reason}{r.reference?' · '+r.reference:''}</p>
            <small>{r.createdAt} · Original {fmt(r.originalMiles)}</small>
            {r.sourceRef && <button type="button" onClick={()=>original(r)}>Open {r.sourceName}</button>}
          </li>)}</ul></details>}
        </>}
      </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
