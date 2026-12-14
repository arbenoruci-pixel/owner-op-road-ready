'use client';
import React,{useState} from 'react';
import d from './nartaDashboard.module.css';
import NartaCaseAdvisor from './NartaCaseAdvisor.jsx';
import {brokerSolution} from '../../lib/narta-ai/advisor-policy.js';
import {CATEGORIES} from '../../lib/broker-requirements/core.js';
import {groupBrokerMemo,partitionBrokerMemo,priorityLabel} from '../../lib/narta-ai/office-dashboard.js';

function Evidence({entry,onArchive,busy,client,contextRows}){
  const {evidence:a,guidance:g}=entry;
  const historical=['delivered','closed','cancelled'].includes(a.loadStatus);
  return <div className={d.evidence}>
    <div className={d.subhead}><strong>{g.title||(Object.hasOwn(CATEGORIES,a.category)?CATEGORIES[a.category]:'Review source')}</strong>
      {!historical&&!a.archived&&<small data-priority={g.priority}>{priorityLabel(g.priority)}</small>}
    </div>
    {!historical&&!a.archived&&<p>{g.action}</p>}
    {!historical&&!a.archived&&['assigned','picked_up'].includes(a.loadStatus)&&<NartaCaseAdvisor key={a.memoId+':'+a.messageId} client={client} evidence={a} contextRows={contextRows} solution={brokerSolution(a.category,g.title==='Temperature conflict')}/>}
    <small className={d.memoSource}>{a.archived?'Archived by office':historical?'Completed load · historical evidence':a.origin==='ai'?'AI suggestion · verify':a.origin==='learned'?'Company memory · verify':'Email evidence'} · {a.receivedAt?new Date(a.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'Time unavailable'}</small>
    <details className={d.source}><summary>Original message excerpt</summary><p className={d.quote}>{a.quote}</p><small>{a.sender}</small></details>
    {(!historical||a.archived)&&<div className={d.memoButtons}>
      <button type="button" className={d.button+' '+d.archiveButton} disabled={busy} onClick={()=>onArchive([a],!a.archived)}>
        {a.archived?'Restore':'Archive warning'}
      </button>
    </div>}
  </div>;
}
function LoadMemo({group,onArchive,openLoad,busy,client,contextRows}){
  const a=group.items[0].evidence;
  const archivable=group.items.map(x=>x.evidence).filter(x=>!x.archived&&!['delivered','closed','cancelled'].includes(x.loadStatus));
  return <article className={d.task}>
    <div className={d.subhead}><strong>Load #{a.loadNumber||'—'}</strong><small>{group.items.length} item{group.items.length===1?'':'s'}</small></div>
    <small>{a.driverName||'Driver'} · {a.loadStatus==='picked_up'?'In transit':a.loadStatus==='assigned'?'Assigned':a.loadStatus||'Review'}</small>
    <Evidence entry={group.items[0]} onArchive={onArchive} busy={busy} client={client} contextRows={contextRows}/>
    {group.items.length>1&&<details className={d.fold}><summary><span>More evidence for this load</span><small>{group.items.length-1}</small></summary>
      {group.items.slice(1).map(item=><Evidence key={item.evidence.memoId} entry={item} onArchive={onArchive} busy={busy} client={client} contextRows={contextRows}/>)}
    </details>}
    <div className={d.memoButtons}>
      <button className={d.button} type="button" onClick={()=>openLoad(a)}>Review load</button>
      {archivable.length>1&&<button className={d.button+' '+d.archiveButton} type="button" disabled={busy}
        onClick={()=>{if(window.confirm('Archive '+archivable.length+' displayed warnings for load #'+a.loadNumber+'? Original messages and load requirements remain unchanged.'))onArchive(archivable,true);}}>Archive this group</button>}
    </div>
  </article>;
}
export default function BrokerMemoInbox({items,error,loading,busy,onArchive,openLoad,client}){
  const [tab,setTab]=useState('action');
  const parts=partitionBrokerMemo(items);
  const groups=groupBrokerMemo(parts[tab]);
  const tabs=[['action','Action'],['review','Review'],['archive','History']];
  return <>
    <div className={d.memoTabs} role="group" aria-label="Filter broker memo">
      {tabs.map(([id,label])=><button type="button" key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}>
        <strong>{error||loading?'—':parts[id].length}</strong><span>{label}</span>
      </button>)}
    </div>
    {error?<p role="alert" className={d.warning}>Could not verify the memo inbox. Check the original mailbox; no items were removed.</p>:
      loading?<p role="status" className={d.muted}>Checking email evidence…</p>:<>
        <small>{tab==='action'?'Current active-load requests requiring review.':tab==='review'?'Acknowledgements, office copies and less certain suggestions.':'Archived warnings and completed-load evidence.'} Original email history is kept. Archive applies to the displayed warning; a new matching message can appear again. Showing evidence from the last 7 days.</small>
        {groups.length>0?<>
          <LoadMemo group={groups[0]} onArchive={onArchive} openLoad={openLoad} busy={busy} client={client} contextRows={items}/>
          {groups.length>1&&<details className={d.fold}><summary><span>Other loads</span><small>{groups.length-1}</small></summary>
            {groups.slice(1).map(g=><LoadMemo key={g.id} group={g} onArchive={onArchive} openLoad={openLoad} busy={busy} client={client} contextRows={items}/>)}
          </details>}
        </>:<p className={d.muted}>{tab==='action'?'No actionable email suggestions in the checked records.':tab==='review'?'No additional review items.':'No recent archived or completed-load evidence.'}</p>}
      </>}
  </>;
}
