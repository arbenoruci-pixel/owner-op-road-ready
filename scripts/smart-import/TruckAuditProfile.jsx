'use client';
import React, {useState} from 'react';
import {jurisdiction} from './core.js';

const sections = [
  ['DOT safety', [
    ['dot', 'Subject to federal motor carrier safety rules'],
    ['rodsRequired', 'Driver must keep records of duty status (RODS)'],
    ['eldExempt', 'Driver operates this truck under an ELD exception'],
    ['controlled30Days', 'Carrier controlled this vehicle for 30 consecutive days'],
    ['cdl', 'Driver operates in a role that requires a CDL'],
    ['forHire', 'For-hire carrier subject to financial-responsibility rules'],
    ['reportableAccident', 'DOT-recordable accident during the period'],
    ['roadsideInspectionIssued', 'Roadside inspection report issued during the period'],
    ['defectReportRequired', 'A driver vehicle inspection report was required for a defect'],
    ['ucrRequired', 'Carrier subject to Unified Carrier Registration'],
  ]],
  ['Registration and tax', [
    ['irp', 'Truck operates under apportioned registration (IRP)'],
    ['hvutProofRequired', 'Proof of heavy vehicle use tax is required for this registration'],
    ['ifta', 'Truck operates under IFTA for this carrier'],
    ['isIftaLicensee', 'Carrier files the IFTA return for this truck'],
  ]],
  ['State road-use tax accounts', [['nyHut','New York HUT'],['kyKyu','Kentucky KYU'],['ctHuf','Connecticut HUF'],['nmWdt','New Mexico weight-distance'],['orWeightMile','Oregon weight-mile']]],
];

const lastQuarterOnly = new Set(['reportableAccident','roadsideInspectionIssued','defectReportRequired','hvutProofRequired']);
export default function TruckAuditProfile({profile, previous, onSave, disabled}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(profile);
  const [error, setError] = useState('');
  function start() {
    setDraft({...profile}); setError(''); setEditing(true);
  }
  async function save(event) {
    event.preventDefault();
    const base = draft.baseJurisdiction?.trim() || '';
    if (base && !jurisdiction(base)) { setError('Enter a valid base state or province, such as NJ.'); return; }
    if (await onSave({...draft, baseJurisdiction: jurisdiction(base) || ''})) setEditing(false);
  }
  if (!editing) return <button type="button" disabled={disabled} onClick={start}>Review applicability</button>;
  return <form className="rr-audit-profile" onSubmit={save}>
    <h3>Which requirements apply?</h3>
    <p>Use the operating facts for this truck, driver and quarter. Leave an answer open when its basis needs checking.</p>
    <div>
      <button type="button" onClick={()=>setDraft({...draft,dot:true,cdl:true,forHire:true,rodsRequired:true})}>Use interstate for-hire CDL settings</button>
      <button type="button" onClick={()=>setDraft({...draft,dot:true,rodsRequired:true,eldExempt:true})}>I use an ELD exception and keep RODS</button>
      {previous && <button type="button" onClick={()=>{const prior=Object.fromEntries(Object.entries(previous.profile).filter(([key])=>!lastQuarterOnly.has(key)));setDraft({...prior,...draft});}}>Use saved operating facts from {previous.quarter}</button>}
    </div>
    <p>Check the selections below before saving. The ELD exception basis has its own evidence check.</p>
    <label>IRP base jurisdiction<input value={draft.baseJurisdiction || ''} placeholder="State or province" onChange={event => setDraft({...draft, baseJurisdiction: event.target.value})}/></label>
    {sections.map(([title, fields]) => <details key={title} open={title==='DOT safety' || undefined}><summary>{title}</summary><fieldset aria-label={title}>
      {fields.map(([key,label]) => <label key={key}>{label}<select value={typeof draft[key] === 'boolean' ? String(draft[key]) : ''} onChange={event => setDraft({...draft, [key]: event.target.value === '' ? null : event.target.value === 'true'})}>
        <option value="">To confirm</option><option value="true">Yes</option><option value="false">No</option>
      </select></label>)}
    </fieldset></details>)}
    {error && <p role="alert">{error}</p>}
    <button className="rr-smart-primary" type="submit" disabled={disabled}>Save applicability</button>
    <button type="button" onClick={() => setEditing(false)} disabled={disabled}>Cancel</button>
  </form>;
}
