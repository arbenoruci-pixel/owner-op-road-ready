'use client';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {quarterPeriod} from './core.js';
import {quarterDistance} from './quarterDistance.js';
import {useOfficerGatewayQuarter} from './useOfficerGatewayQuarter.js';
import {auditCandidates,walletCandidateFile} from './truckAuditCandidates.js';
import QuarterlyMileage from './QuarterlyMileage.jsx';
import SmartImportPanel from './SmartImportPanel.jsx';
import OfficerSimulationScreen from './OfficerSimulationScreen.jsx';
import TruckAuditProfile from './TruckAuditProfile.jsx';
import TruckAuditLoads from './TruckAuditLoads.jsx';
import TruckAuditRule, {statusNames} from './TruckAuditRule.jsx';
import {evaluateTruckAudit} from './truckAuditRules.js';
import {auditTruckKey, emptyTruckAuditArchive, buildTruckAuditInventory} from './truckAuditInventory.js';
import {auditAccountId, readTruckAuditArchive, saveTruckAuditProfile, saveTruckAuditReview, saveTruckAuditEvidence, linkTruckAuditEvidence, openTruckAuditEvidence, assignTruckAuditLoad} from './truckAuditData.js';
import {loadOwnerMyLoadAuditSource, readMyLoadAuditOriginal} from './myLoadAuditSource.js';
import './truckAudit.css';

const currentQuarter=day=>day.slice(0,4)+'-Q'+Math.ceil(Number(day.slice(5,7))/3);
const friendly=reason=>reason?.message || 'Could not complete this action. Check the source and try again.';
function download(blob,name) {
  const url=URL.createObjectURL(blob), anchor=document.createElement('a');
  anchor.href=url; anchor.download=name || 'source-original'; document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function exportReview(items,truck,driver,quarter) {
  const escape=value=>'"'+String(value??'').replace(/^([=+@\-\t\r])/,"'$1").replaceAll('"','""')+'"';
  const rows=[['Truck','Driver','Quarter','Requirement','Status','Reason','Reviewed source','Evidence note','Official guidance'],
    ...items.map(r=>[truck,driver,quarter,r.title,statusNames[r.state],r.reason,r.record?.sourceRef,r.record?.note,r.sourceUrl])];
  download(new Blob([rows.map(r=>r.map(escape).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'truck-'+truck.replace(/[^a-z0-9_-]/gi,'-')+'-'+quarter+'-audit-checklist.csv');
}

export default function TruckAuditScreen({state={},business={},owner={},documents=[],today,initialDriverId,initialMonth,onBack,onWallet,onOriginal,view,onOpenExistingDay}) {
  const [account,setAccount]=useState(auditAccountId);
  const entryAccount=useRef(account);
  useEffect(()=>{
    const update=()=>setAccount(auditAccountId());
    const events=['storage','focus','pageshow','road-ready-truck-audit-updated'];
    events.forEach(name=>window.addEventListener(name,update));
    document.addEventListener('visibilitychange',update);
    return ()=>{events.forEach(name=>window.removeEventListener(name,update)); document.removeEventListener('visibilitychange',update);};
  },[]);
  const title=view==='officer'?'DOT officer simulator':'Truck audit';
  if (!account) return <main className="rr-month" aria-label={title}><header><button type="button" onClick={onBack}>‹ My month</button><h1>{title}</h1></header><p role="status">Sign in to your RoadReady account to open truck records and save evidence.</p></main>;
  // The old Home props can outlive an account-change event while the new workspace loads.
  if(view==='officer' && account!==entryAccount.current) return <main className="rr-month" aria-label={title}><header><button type="button" onClick={onBack}>‹ My month</button><h1>{title}</h1></header><p role="status">Account changed. Reopen My month in the new workspace to review its records.</p></main>;
  return <AuditWorkspace key={account} {...{account,state,business,owner,documents,today,initialDriverId,initialMonth,onBack,onWallet,onOriginal,view,onOpenExistingDay}}/>;
}

function AuditWorkspace({account,state,business,owner,documents,today,initialDriverId,initialMonth,onBack,onWallet,onOriginal,view,onOpenExistingDay}) {
  const officerView=view==='officer';
  const title=officerView?'DOT officer simulator':'Truck audit';
  const [driverId,setDriver]=useState(initialDriverId || state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary');
  const drivers=state.teamDrivers?.length ? state.teamDrivers : [{id:state.activeDriverId || 'driver_primary',name:state.driverProfile?.name || 'Current driver'}];
  const driverName=drivers.find(d=>d.id===driverId)?.name || driverId;
  const initialQuarter=currentQuarter(initialMonth && /^\d{4}-\d{2}$/.test(initialMonth) ? initialMonth+'-01' : today);
  const [quarter,setQuarter]=useState(initialQuarter);
  const [yearText,setYearText]=useState(quarter.slice(0,4));
  const defaultTruck=auditTruckKey(state.currentTruck || state.driver?.truck || state.driverProfile?.truckNumber || '');
  const [truck,setTruck]=useState(defaultTruck), [unitInput,setUnitInput]=useState(defaultTruck);
  const pickedUnit=useRef(Boolean(defaultTruck));
  const [filter,setFilter]=useState('attention'), [compare,setCompare]=useState(false);
  const [gatewayIntent,setGatewayIntent]=useState(null);
  const [archive,setArchive]=useState(emptyTruckAuditArchive),[archiveStatus,setArchiveStatus]=useState('loading');
  const [myLoad,setMyLoad]=useState(null),[sourceRevision,setSourceRevision]=useState(0);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    let live=true, revision=0;
    async function refresh() {
      const seq=++revision;
      if (!account) {setArchive(emptyTruckAuditArchive());setArchiveStatus('unlinked');return;}
      try {
        const data=await readTruckAuditArchive({accountId:account});
        if(live && seq===revision && auditAccountId()===account){setArchive(data);setArchiveStatus('loaded');}
      } catch(reason) { if(live && seq===revision){setArchiveStatus('unavailable');setError(friendly(reason));} }
    }
    refresh(); const events=['road-ready-truck-audit-updated','storage','focus'];
    events.forEach(name=>window.addEventListener(name,refresh));
    return ()=>{live=false;events.forEach(name=>window.removeEventListener(name,refresh));};
  },[account]);
  useEffect(()=>{
    let live=true;
    setMyLoad(null);
    loadOwnerMyLoadAuditSource({accountId:account}).then(source=>{
      if(live && auditAccountId()===account) setMyLoad(source);
    }).catch(()=>{if(live)setMyLoad({status:'unavailable',message:'Could not read the MyLoad workspace.',loads:[]});});
    return ()=>{live=false;};
  },[account,sourceRevision]);
  const inventory=useMemo(()=>buildTruckAuditInventory({state,business,owner,documents,archive,accountId:account,truck,driverId,quarter,myLoad}),[state,business,owner,documents,archive,account,truck,driverId,quarter,myLoad]);
  useEffect(()=>{
    if(!pickedUnit.current && archiveStatus==='loaded' && myLoad && inventory.trucks.length===1){
      pickedUnit.current=true;setTruck(inventory.trucks[0]);setUnitInput(inventory.trucks[0]);
    }
  },[inventory.trucks,archiveStatus,myLoad]);
  const period=quarterPeriod(quarter);
  const mileageOwner=useMemo(()=>({...owner,mileageImports:(owner.mileageImports || []).filter(row=>!(row.workspaceId || row.accountId) || (row.workspaceId || row.accountId)===account)}),[owner,account]);
  const gateway=useOfficerGatewayQuarter({accountId:officerView?account:'',truck,quarter,owner:mileageOwner,revision:sourceRevision});
  const distanceOwner=officerView?gateway.owner:mileageOwner;
  const distance=useMemo(()=>{
    const result=quarterDistance({state,owner:distanceOwner,driverId,truck,quarter,today});
    return officerView && gateway.status==='ready' ? {...result,officerGatewayChecked:true} : result;
  },[state,distanceOwner,driverId,truck,quarter,today,officerView,gateway.status]);
  const candidates=useMemo(()=>auditCandidates({inventory,wallet:state.dotWallet,business,truck,accountId:account,period:quarterPeriod(quarter),documents:documents.filter(doc=>!(doc.accountId || doc.workspaceId) || (doc.accountId || doc.workspaceId)===account),distance}),[inventory,documents,distance,account,state.dotWallet,business,truck,quarter]);
  const previousProfile=Object.values(archive.profileByTruck).filter(row=>row.truck===truck && row.driverId===driverId && row.quarter<quarter).sort((a,b)=>b.quarter.localeCompare(a.quarter))[0];
  const report=useMemo(()=>{
    const evidence=inventory.ruleEvidence;
    return evaluateTruckAudit({truck,driverId,baseJurisdiction:inventory.profile.baseJurisdiction,profile:inventory.profile,period:quarterPeriod(quarter),evidence,today,mileage:inventory.mileage});
  },[inventory,truck,driverId,quarter,today]);
  const writable=Boolean(account && truck && driverId && archiveStatus==='loaded');
  const selection={accountId:account,truck,quarter,driverId};
  async function act(work,success) {
    if(busy) return false;
    setError('');setNotice('');setBusy(true);
    try {
      if(!account || auditAccountId()!==account)throw Error('Your account changed. Reopen Truck audit.');
      const result=await work();
      if(auditAccountId()!==account)throw Error('Your account changed. Reopen Truck audit.');
      setNotice(success||'');return result ?? true;
    } catch(reason) {setError(friendly(reason));return false;}
    finally {setBusy(false);}
  }
  function selectTruck(raw) {
    const unit=auditTruckKey(raw);
    if(!unit || unit.length>48){setError('Enter the truck or unit number as it appears in your records.');return;}
    pickedUnit.current=true;setError('');setNotice('');setUnitInput(unit);setTruck(unit);setCompare(false);
  }
  function selectYear() {
    const year=Number(yearText);
    if(/^\d{4}$/.test(yearText) && year>=1900 && year<=Number(today.slice(0,4))+1) {setQuarter(yearText+quarter.slice(4));setError('');setNotice('');}
    else {setYearText(quarter.slice(0,4));setError('Enter a valid report year.');}
  }
  async function showOriginal(doc) {
    setError('');
    try {
      if(doc.source==='Wallet') { download(walletCandidateFile(doc),doc.name); }
      else if(doc.source==='MyLoad') {
        const blob=await readMyLoadAuditOriginal({accountId:account, document:doc});
        if(!blob?.size)throw Error('The original could not be read.');
        download(blob,doc.name);
      } else { await onOriginal(doc); }
    } catch(reason) {setError(friendly(reason));}
  }
  const scopeKey=JSON.stringify([truck,driverId,quarter]);
  const counts=report.counts;
  function renderRule(item,initialOpen=false) {
    return <TruckAuditRule key={scopeKey+item.id} {...{item,busy,writable,period,today}} initialOpen={initialOpen===true} attachments={inventory.evidence.filter(row=>row.ruleId===item.id)} review={inventory.reviews[item.id]} candidate={candidates[item.id]} onOpenCandidate={showOriginal} onWallet={onWallet}
            onLink={(doc,periodStart,periodEnd)=>act(async()=>{
              if(doc.source==='Wallet')return saveTruckAuditEvidence({...selection,ruleId:item.id,periodStart,periodEnd,file:walletCandidateFile(doc)});
              if(doc.source==='MyLoad'){
                const original=await readMyLoadAuditOriginal({accountId:account,document:doc});
                return saveTruckAuditEvidence({...selection,ruleId:item.id,periodStart,periodEnd,file:new File([original],doc.name || 'Original',{type:original.type})});
              }
              return linkTruckAuditEvidence({...selection,ruleId:item.id,periodStart,periodEnd,document:doc});
            },'Original linked. Review its contents and dates.')}
            onAttach={(file,periodStart,periodEnd)=>act(()=>saveTruckAuditEvidence({...selection,ruleId:item.id,file,periodStart,periodEnd}),'Original saved. Review the evidence to confirm coverage.')}
            onOpen={row=>act(()=>openTruckAuditEvidence({accountId:account,id:row.id}),'')}
            onReview={review=>act(()=>saveTruckAuditReview({...selection,ruleId:item.id,review:{...review,ruleId:item.id,truck,driverId}}),'Evidence review saved.')}/>;
  }

  if(gatewayIntent) return <main className="rr-month rr-truck-audit" aria-label="Import gateway report">
    <header><button type="button" onClick={()=>setGatewayIntent(null)}>‹ {title}</button><h1>Import gateway report</h1></header>
    <SmartImportPanel state={state} initialGateway={gatewayIntent} onDone={()=>{setGatewayIntent(null);setNotice('Gateway report saved. Review the refreshed comparison.');}}/>
  </main>;

  return <main className="rr-month rr-truck-audit" aria-label={title}>
    <header><button type="button" onClick={onBack}>‹ My month</button><h1>{title}</h1></header>
    <section aria-label="Audit selection" className="rr-audit-scope">
      <div className="rr-smart-fields"><label>Driver<select aria-label="Driver" value={driverId} disabled={busy} onChange={e=>{setDriver(e.target.value);setNotice('');setError('');}}>{drivers.map(d=><option key={d.id} value={d.id}>{d.name || d.id}</option>)}</select></label>
        <label>Truck<select aria-label="Audit truck" value={inventory.trucks.includes(truck) ? truck : ''} disabled={busy} onChange={e=>{if(e.target.value)selectTruck(e.target.value);else{setTruck('');setUnitInput('');setCompare(false);}}}><option value="">Choose or enter a unit</option>{inventory.trucks.map(t=><option key={t} value={t}>{t}</option>)}</select></label>
        <label>Year<input type="text" inputMode="numeric" maxLength="4" value={yearText} disabled={busy} onBlur={selectYear} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onChange={e=>setYearText(e.target.value)}/></label>
        <label>Audit quarter<select value={quarter.slice(-1)} disabled={busy} onChange={e=>{setQuarter(quarter.slice(0,5)+'Q'+e.target.value);setError('');setNotice('');}}>{[1,2,3,4].map(q=><option key={q} value={q}>Q{q}</option>)}</select></label>
      </div>
      {!truck && <form onSubmit={e=>{e.preventDefault();selectTruck(unitInput);}}><div className="rr-smart-fields"><label>Truck or unit number<input value={unitInput} maxLength={48} onChange={e=>setUnitInput(e.target.value)}/></label></div><button type="submit" disabled={!unitInput.trim()}>Use this truck</button></form>}
      {truck && !officerView && <TruckAuditProfile key={scopeKey} profile={inventory.profile} previous={previousProfile} disabled={!writable || busy} onSave={profile=>act(()=>saveTruckAuditProfile({...selection,profile}),'Applicability saved.')}/>}
    </section>
    {archiveStatus==='unlinked' && <p role="status">Sign in to your RoadReady account to save truck evidence and review decisions.</p>}
    {archiveStatus==='loading' && <p role="status">Reading audit records…</p>}
    {archiveStatus==='unavailable' && <p role="alert">Saved audit records are unavailable. Reopen this view after restoring access.</p>}
    {error && <p className="rr-smart-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {myLoad?.status==='unavailable' && <p role="status">MyLoad is unavailable. The inventory below includes available RoadReady records.</p>}
    {!officerView && <details><summary>Data sources</summary>{inventory.sourceNotes.map(note=><p key={note}>{note}</p>)}{!myLoad && <p>Checking MyLoad…</p>}<button type="button" onClick={()=>setSourceRevision(n=>n+1)}>Refresh MyLoad</button></details>}
    {officerView && truck && <OfficerSimulationScreen key={scopeKey} {...{account,state,truck,driverId,driverName,quarter,today,report,distance,archiveStatus,renderRule,onOpenExistingDay}}
      owner={distanceOwner} gateway={gateway} documents={documents.filter(doc=>!(doc.accountId || doc.workspaceId) || (doc.accountId || doc.workspaceId)===account)} profile={inventory.profile} onImport={()=>setGatewayIntent({truck,quarter,driverId})}
      profileControl={<TruckAuditProfile key={scopeKey} profile={inventory.profile} previous={previousProfile} disabled={!writable || busy} onSave={profile=>act(()=>saveTruckAuditProfile({...selection,profile}),'Applicability saved.')}/>}
      onRefresh={()=>{setSourceRevision(n=>n+1);window.dispatchEvent(new Event('road-ready-truck-audit-updated'));}}/>}
    {!officerView && truck && archiveStatus!=='loading' && archiveStatus!=='unavailable' && <>
      <section><h2>Audit checklist · {truck}</h2>
        <p>{period.start} to {period.end} · {driverName}</p>
        <div className="rr-audit-filters" aria-label="Filter checklist">{[['attention','Needs attention',counts.review+counts.missing],['all','All',report.items.length],['missing','Missing',counts.missing],['review','To review',counts.review],['verified','Verified',counts.verified],['notApplicable','Does not apply',counts.notApplicable]].map(([value,label,count])=><button key={value} type="button" aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label} ({count})</button>)}</div>
      </section>
      {report.groups.map(g=>{
        const priority={missing:0,review:1,verified:2,notApplicable:3};
        const items=g.items.filter(item=>filter==='attention' ? item.state==='missing' || item.state==='review' : filter==='all' || item.state===filter)
          .sort((a,b)=>priority[a.state]-priority[b.state] || Number(Boolean(candidates[b.id]))-Number(Boolean(candidates[a.id])));
        if(!items.length)return null;
        const conditional=item=>filter==='attention' && item.expected===null && !candidates[item.id];
        const primary=items.filter(item=>!conditional(item)), pending=items.filter(conditional);
        return <section key={g.id} className="rr-smart-review rr-audit-group"><h2>{g.title}</h2>
          {primary.map(renderRule)}
          {pending.length>0 && <details className="rr-audit-applicability"><summary>Confirm applicability ({pending.length})</summary>
            {pending.map(renderRule)}
          </details>}

        </section>;
      })}
      {filter!=='all' && (filter==='attention' ? !counts.missing && !counts.review : !counts[filter]) && <p>No requirements with this status for the selection.</p>}
      <button type="button" onClick={()=>exportReview(report.items,truck,driverName,quarter)}>Export checklist CSV</button>
      <section className="rr-smart-review"><h2>Quarterly distance review</h2>
        <button type="button" aria-expanded={compare} onClick={()=>setCompare(open=>!open)}>{compare?'Close comparison':'Compare gateway and logbook miles'}</button>
        <button type="button" onClick={()=>setGatewayIntent({truck,quarter,driverId})}>Import gateway report</button>
        {compare && <QuarterlyMileage key={scopeKey} {...{state,driverId,owner,documents,today,onOriginal:showOriginal}} onImport={value=>setGatewayIntent(value?.truck ? {...value,driverId} : {truck,quarter,driverId})} initialTruck={truck} initialQuarter={quarter}/>}
      </section>
    </>}
    {!officerView && <TruckAuditLoads key={scopeKey} {...{inventory,truck,quarter,busy,writable}} onAssign={load=>act(()=>assignTruckAuditLoad({...selection,loadId:load.id}),'Truck and driver assignment saved in the audit archive.')} onOriginal={showOriginal}/>}
  </main>;
}
