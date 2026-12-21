'use client';
import React,{useEffect,useRef,useState} from 'react';
import {loadReport,groups,trips,payments,payouts,dollars,costInput} from './loadReview.js';
import {retryInboxRead} from './inboxRead.js';
import {isAccessDenied} from './operatorRead.js';
import s from './loadReview.module.css';

const stamp=value=>new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/Chicago'})+' CT';
const title={review:'Needs review',waiting:'In progress',costs:'Costs to allocate',history:'Historical records',complete:'Complete'};
const routes={missing:'No booking thread',unverified:'Team unverified',review:'Check thread',matched:'Saved match · checked again before sending'};
function Costs({row,client,onSaved}){
  const m=row.money;
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  const fields=[['fuel','Fuel'],['tolls','Tolls'],['other','Other costs & overhead']];
  if(m.feeCents==null)fields.push(['fee','Factoring fee']);
  async function save(event){
    event.preventDefault();
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const input=costInput(row,new FormData(event.currentTarget));
      const result=await client.rpc('rr_company_myload_save_costs',input);
      if(result.error||result.data!==input.p_version+1)throw Error('Refresh and check the saved costs before trying again.');
      onSaved(row.number);
    }catch(e){setError(e.message||'Check the values and refresh.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <details className={s.form}>
    <summary>{m.allocation?'Edit trip costs':'Allocate trip costs'}</summary>
    <p>Enter Narta’s share once. Exclude driver-paid fuel, costs already listed above and reimbursements already counted. These allocations only affect this trip’s profit.</p>
    <form onSubmit={save}>
      <div className={s.fields}>
        {fields.map(([name,label])=><label key={name}>{label} ($)
          <input name={name} inputMode="decimal" required autoComplete="off" maxLength={10}
            defaultValue={m.allocation?(m.allocation[name]/100).toFixed(2):''} placeholder="0.00"/>
        </label>)}
      </div>
      <label className={s.confirm}><input type="checkbox" required/> I checked all costs for this load, including any zeros.</label>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy?'Saving…':'Save trip costs'}</button>
    </form>
  </details>;
}
function Trip({row,client,open,onSaved,showEmail}){
  const {money:m,dispatch:d,coverage:c}=row;
  const route=row.priorArrivalJob?null:routes[d.route];
  const first=row.group==='history'?row.records[0]||'Historical documents and mail':row.actions[0]||row.pending[0]||title[row.group];
  const facts=[
    ['Invoice',m.invoiceCents],['Verified funding',m.fundedCents],['Driver share',m.driverPay!=='na'?m.driverShareCents:null],
    ['Carrier receipts',m.receiptCostCents||null],['Factor fee',m.feeCents??m.allocation?.fee],
    ['Adjustments',m.adjustmentCents],['Fuel',m.allocation?.fuel],['Tolls',m.allocation?.tolls],
    ['Other costs',m.allocation?.other],[m.missingCosts?'Known costs':'Total costs',m.costCents],
    [m.missingCosts?'Recorded margin':'Net after entered costs',m.profitCents],
  ].filter(([,v])=>Number.isSafeInteger(v));
  const go=(focus,issue)=>open('review:'+row.id,{loadId:row.id,operatorId:row.operatorId,focus,issue});
  return <details className={s.row} data-return={'review:'+row.id}>
    <summary>
      <span><strong>#{row.number} · {row.driver||row.broker}</strong>
        <small>{trips[row.trip]} · {payments[m.payment]}</small>
        <small data-group={row.group}>{first}{row.group!=='history'&&row.actions.length>1?' · +'+(row.actions.length-1):''}</small>
      </span>
      <b>{m.invoiceCents?dollars(m.invoiceCents):'›'}</b>
    </summary>
    <div className={s.body}>
      <p>{row.broker}{row.actualDate?' · Delivered '+row.actualDate:''}</p>
      {row.records.map(note=><p key={note}>{note}</p>)}
      {row.actions.length>0&&row.group!=='history'&&<ul>{row.actions.map(x=><li key={x}>{x}</li>)}</ul>}
      <p>{row.docs.ratecon?'Rate con on file':'Check rate con'} · BOL {c.bols}/{c.pickups} · POD {c.pods}/{c.drops} stops</p>
      {route&&<p>Reply All · {route}</p>}
      {d.detentionAt&&<p>Check detention terms at {stamp(d.detentionAt)}</p>}
      {d.layover==='recorded'&&<p>Layover revision on file</p>}
      {d.revisedRate!=='na'&&<p>Revised rate · {d.revisedRate}{d.lumperCents?' · Lumper '+dollars(d.lumperCents):''}</p>}
      {row.due&&<p>Invoice check scheduled {stamp(row.due)}</p>}
      <p>{m.invoiceNumber||payments[m.payment]} · {payouts[m.driverPay]}{m.driverWeek?' · Week of '+m.driverWeek:''}</p>
      {m.invoiceCents&&<dl>{facts.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{dollars(v)}</dd></div>)}</dl>}
      {m.missingCosts&&m.invoiceCents>0&&<small>Costs incomplete. Margin excludes any unrecorded costs and fees.</small>}
      {m.payment==='manual_paid'&&<small>Payment recorded by the office. Bank posting unverified here.</small>}
      {row.returnOpen&&<p>Return open · check the existing paperwork before billing.</p>}
      <div className={s.actions}>
        <button type="button" onClick={()=>go('load',route||(d.holds&&!row.priorArrivalJob)?'broker-hold':undefined)}>{route||(d.holds&&!row.priorArrivalJob)?'Check Reply All':'Open load'}</button>
        {(route||row.mailReview||d.detention==='review'||d.layover==='review')&&<button type="button" onClick={showEmail}>Emails</button>}
        <button type="button" onClick={()=>go('documents',row.rules.includes('bol_unlinked')?'missing-bol':undefined)}>Documents</button>
        {(m.invoiceCents>0||['delivered','closed'].includes(row.trip))&&
          <button type="button" onClick={()=>go(m.invoiceCents?'billing':'invoice')}>Billing</button>}
      </div>
      {Number.isSafeInteger(m.marginCents)&&<Costs key={m.basis+':'+m.version} row={row} client={client} onSaved={onSaved}/>}
    </div>
  </details>;
}
// Keep a single owner-scoped result for both Load review and Needs Attention.
export function useLoadReview(client,ownerId,refresh,minute){
  const [state,setState]=useState(null),[retry,setRetry]=useState(0);
  const api=client.networkClient||client;
  useEffect(()=>{
    if(!ownerId){setState(null);return;}
    let active=true;
    const controller=new AbortController();
    setState(old=>({ownerId,pending:true,report:old?.ownerId===ownerId?old.report:null}));
    async function read(){
      try{
        const result=await retryInboxRead(()=>api.rpc('rr_company_myload_review'),{signal:controller.signal,delayMs:750});
        if(result.error)throw result.error;
        const next=loadReport(result.data);
        if(active)setState({ownerId,report:next});
      }catch(error){
        if(active)setState(old=>({ownerId,error:true,report:old?.ownerId===ownerId&&!isAccessDenied(error)?old.report:null}));
      }
    }
    void read();
    return ()=>{active=false;controller.abort();};
  },[api,ownerId,refresh,retry,minute]);
  return {...(ownerId&&state?.ownerId===ownerId?state:{pending:!!ownerId}),reload:()=>setRetry(n=>n+1)};
}
export default function LoadReview({client,check,query,open,showEmail}){
  const {report,error,pending,reload}=check;
  const [filter,setFilter]=useState('all'),[saved,setSaved]=useState('');
  const api=client.networkClient||client;
  const issue=error&&<div className={s.box} role="alert">
    {report?.rows.length?'Showing the last load review from '+stamp(report.at)+'.':'Load review unavailable.'} <button type="button" onClick={reload}>Retry</button>
  </div>;
  if(error&&!report?.rows.length)return issue;
  if(pending&&!report?.rows.length)return <div className={s.box} aria-busy="true">Checking loads…</div>;
  if(!report?.rows.length)return null;
  const q=query.trim().toLowerCase();
  const rows=report.rows.filter(r=>!q||[r.number,'#'+r.number,r.broker,r.driver,r.money.invoiceNumber].some(a=>a?.toLowerCase().includes(q)));
  const byGroup=Object.keys(groups).map(key=>[key,rows.filter(x=>x.group===key)]);
  const shown=byGroup.flatMap(([k,list])=>filter==='all'||k===filter?list:[]);
  const paid=rows.filter(x=>['manual_paid','paid'].includes(x.money.payment)).length;
  return <>{issue}<details className={s.box} aria-busy={!!pending}>
    <summary><strong>Load review</strong><span>{pending?'Updating…':error?'Last check':rows.length+' loads · '+paid+' paid'}</span></summary>
    <div className={s.body}>
      <small>Recent FirstLine loads · {stamp(report.at)} · {paid} paid</small>
      {report.truncated&&<p role="alert">Partial check. Open the full route for unverified stops.</p>}
      {saved&&<p role="status">Trip costs saved for #{saved}.</p>}
      <div className={s.actions} role="group" aria-label="Filter load review">
        {[['all',rows],...byGroup].map(([k,list])=><button key={k} type="button" aria-pressed={filter===k}
          onClick={()=>setFilter(k)}>{groups[k]||'All'} {list.length}</button>)}
      </div>
      {shown.map(row=><Trip key={row.id} row={row} client={api} open={open} showEmail={showEmail} onSaved={n=>{setSaved(n);reload();}}/>)}
      {!shown.length&&<p>No matching loads.</p>}
    </div>
  </details></>;
}
