'use client';
import React, {useState} from 'react';

export default function TruckAuditLoads({inventory,truck,quarter,onAssign,onOriginal,busy,writable}) {
  const [scope,setScope] = useState('quarter');
  const [filter,setFilter] = useState('');
  const [assignId,setAssignId] = useState('');
  const [expanded,setExpanded] = useState(false);
  const [limit,setLimit] = useState(30);
  const all = inventory.allLoads || [];
  const records = scope === 'quarter' ? inventory.loads : scope === 'all' ? all.filter(load=>truck && load.truck === truck) : scope === 'unassigned' ? all.filter(load=>load.assignmentNeeded) : scope === 'everything' ? all : inventory.undated;
  const needle=filter.trim().toLowerCase();
  const matching=(records || []).filter(load=>[load.loadNo,load.origin,load.destination,load.pickup,load.delivery].some(value=>String(value || '').toLowerCase().includes(needle)));
  return <section className="rr-smart-review rr-audit-loads"><h2>Load folders</h2>
    <p>{truck ? (inventory.loads?.length || 0)+' assigned to this truck in '+quarter+'.' : 'Choose a truck to check assigned trips.'} {inventory.unassigned?.length>0 && <strong>{inventory.unassigned.length} need a truck or driver confirmed this quarter.</strong>}</p>
    <button type="button" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>{expanded ? 'Close load list' : 'Review loads'}</button>
    {expanded && <>
      <div className="rr-smart-fields"><label>Show loads<select value={scope} onChange={event=>{setScope(event.target.value);setLimit(30);}}>
        <option value="quarter">This truck · selected quarter</option><option value="all">This truck · all dates</option>
        <option value="unassigned">Truck assignment to review · all dates</option><option value="everything">All available loads · all dates</option><option value="undated">Dates to review</option>
      </select></label><label>Find a load<input type="search" placeholder="Load number or location" value={filter} onChange={event=>{setFilter(event.target.value);setLimit(30);}}/></label></div>
      {!matching.length && <p>No matching loads in this view.</p>}
      {matching.slice(0,limit).map(load=><details className="rr-audit-rule" key={load.id}>
        <summary><span>Load {load.loadNo || 'without a number'}</span><small>{load.pickup || load.delivery || 'Date unconfirmed'}</small></summary>
        <div className="rr-audit-rule-body">
          <p>{[load.origin,load.destination].filter(Boolean).join(' → ') || 'Route not recorded'}</p>
          <p>{load.source || 'RoadReady'} · {load.truck ? 'Truck '+load.truck : 'Truck unconfirmed'} · {load.documentCount ?? load.documents?.length ?? 0} linked documents</p>
          {(load.documents || []).map((doc,i)=><button type="button" key={doc.local_id || doc.id || i} onClick={()=>onOriginal(doc)}>{doc.original_file_name || doc.name || doc.title || doc.type || 'Open document'}</button>)}
          {writable && load.assignable && !load.truck && truck && (assignId===load.id ? <div><p>Confirm the selected driver drove truck <b>{truck}</b> for this load?</p><button type="button" disabled={busy} onClick={async()=>{if(await onAssign(load))setAssignId('');}}>Confirm truck {truck}</button><button type="button" onClick={()=>setAssignId('')}>Cancel</button></div> : <button type="button" disabled={busy} onClick={()=>setAssignId(load.id)}>Assign to truck {truck}</button>)}
        </div>
      </details>)}
      {limit < matching.length && <button type="button" onClick={()=>setLimit(n=>n+30)}>Show more loads ({matching.length-limit} left)</button>}
    </>}
  </section>;
}
