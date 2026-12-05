import React, {useEffect,useRef,useState} from 'react';
import {planHistoryRepair} from '../../core/compliance/repairHistory.js';

const statusNames = {SB:'Sleeper berth', OFF:'Off duty', ON:'On duty', D:'Driving'};
const dates = new Intl.DateTimeFormat('en-US', {weekday:'short', month:'short', day:'numeric', year:'numeric', timeZone:'UTC'});
const dayLabel = day => dates.format(new Date(day+'T12:00:00Z'));
const countLabel = (count, unit) => count+' '+unit+(count===1?'':'s');

function clock(minute) {
  const hour=Math.floor(minute/60)%24;
  return (hour%12 || 12)+':'+String(minute%60).padStart(2,'0')+(hour<12?' AM':' PM');
}
function rangeLabel(row) {
  return clock(row.startMin)+'–'+clock(row.endMin)+(row.endMin===1440?' (midnight)':'');
}
function byDay(rows) {
  const groups=new Map();
  for (const row of rows) {
    if (!groups.has(row.day)) groups.set(row.day,[]);
    groups.get(row.day).push(row);
  }
  return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b));
}

export default function BulkDutyReview({state, onBack, onApply, onOpenDay, loadReceipt}) {
  const [plan,setPlan]=useState(()=>planHistoryRepair(state));
  const [skipped,setSkipped]=useState(()=>new Set());
  const [notice,setNotice]=useState('');
  const [changedDays,setChangedDays]=useState([]);
  const [receipt,setReceipt]=useState(null);
  const [saving,setSaving]=useState(false);
  const inFlight=useRef(false);
  const latestState=useRef(state);
  latestState.current=state;
  useEffect(()=>{
    if (!loadReceipt) return;
    let request=0;
    const refresh=async()=>{
      const current=++request;
      try {
        const saved=await loadReceipt();
        if (current!==request) return;
        if (saved?.phase==='applied' && Array.isArray(saved.days) && Array.isArray(saved.candidateIds)) {
          setReceipt(saved);
          setPlan(planHistoryRepair(latestState.current));
        } else setReceipt(null);
      } catch {
        // Local receipt lookup is independent of reviewing this driver's records.
      }
    };
    refresh();
    window.addEventListener('road-ready-confirmed-duty-delivery',refresh);
    return ()=>{
      request++;
      window.removeEventListener('road-ready-confirmed-duty-delivery',refresh);
    };
  },[loadReceipt]);
  const driverName=state.teamDrivers?.find(driver=>driver.id===plan.driverId)?.name || state.driverProfile?.name || state.driver?.name;
  const selected=plan.candidates.filter(row=>!skipped.has(row.id));
  const grouped=byDay(plan.candidates);
  const selectedDayCount=new Set(selected.map(row=>row.day)).size;
  const repairedDays=[...new Set([...(receipt?.days || []),...changedDays])].sort();

  function toggle(id) {
    setSkipped(previous=>{
      const next=new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  async function apply() {
    if (!selected.length || inFlight.current) return;
    inFlight.current=true;
    setSaving(true);
    let result;
    try {
      result=await onApply(plan,selected.map(row=>row.id));
    } catch (error) {
      setNotice(error?.message || 'Could not confirm this change on this device.');
      return;
    } finally {
      inFlight.current=false;
      setSaving(false);
    }
    if (!result.ok) {
      setNotice(result.reason || 'The log has changed. Review the updated intervals.');
      if(result.state && result.state.view==='dutyGapReview') {
        setPlan(planHistoryRepair(result.state));
        setSkipped(new Set());
      }
      return;
    }
    setNotice('Repaired '+countLabel(selected.length,'gap')+' across '+countLabel(result.days.length,'day')+'.');
    setChangedDays(previous=>[...new Set([...previous,...result.days])].sort());
    setPlan(planHistoryRepair(result.state));
  }
  return <main className="bulk-duty-review" aria-labelledby="duty-review-title">
    <button className="duty-review-back" type="button" onClick={onBack}>‹ Logbook</button>
    <header><h1 id="duty-review-title">Review log gaps</h1>
      {driverName && <p className="duty-review-driver">{driverName}</p>}
    </header>
    {notice && <p className="duty-review-notice" role="status">{notice}</p>}
    {receipt && <p className="duty-review-notice" role="status">This device saved the repairs for {countLabel(receipt.candidateIds.length,'gap')} across {countLabel(receipt.days.length,'day')}.</p>}
    {grouped.length>0 ? <section aria-label="Status continuations">
      <h2>{countLabel(plan.candidates.length,'gap')} across {countLabel(grouped.length,'day')}</h2>
      <p>Each interval shows the preceding duty status. Keep it selected if that status continued until the next recorded change.</p>
      {grouped.map(([day,rows])=><details key={day}>
        <summary>{dayLabel(day)} <span>{countLabel(rows.length,'gap')}</span></summary>
        {rows.map(row=><label className="duty-review-row" key={row.id}>
          <input type="checkbox" checked={!skipped.has(row.id)} disabled={saving} onChange={()=>toggle(row.id)}
            aria-label={day+' '+row.status+' '+rangeLabel(row)}/>
          <span><b>{statusNames[row.status] || row.status}</b><small>{rangeLabel(row)}</small></span>
        </label>)}
      </details>)}
      <div className="duty-review-confirm">
        <p>{countLabel(selectedDayCount,'day')} selected. Corrected signed days will need your signature again.</p>
        <button type="button" disabled={!selected.length || saving} onClick={apply}>{saving?'Verifying device…':'Confirm and repair '+countLabel(selected.length,'gap')}</button>
      </div>
    </section> : <p>{repairedDays.length && !plan.excluded.length?'All reviewed gaps are covered.':'No recorded status continuations to apply.'}</p>}
    {repairedDays.length>0 && <section aria-label="Repaired days"><details><summary>Repaired days <span>{repairedDays.length}</span></summary>
      {repairedDays.map(day=><button className="duty-review-link" key={day} type="button" onClick={()=>onOpenDay(day,true)}>{dayLabel(day)} · Open day</button>)}
    </details>
    </section>}
    {plan.excluded.length>0 && <section aria-label="Individual review"><h2>Review individually</h2>
      {byDay(plan.excluded).map(([day,rows])=><details key={day}>
        <summary>{dayLabel(day)} <span>{countLabel(rows.length,'gap')}</span></summary>
        {rows.map((row,i)=><p className="duty-review-other" key={i}><b>{rangeLabel(row)}</b><small>{row.reason}</small></p>)}
        <button className="duty-review-link" type="button" onClick={()=>onOpenDay(day,false)}>Review this day</button>
      </details>)}
    </section>}
  </main>;
}
