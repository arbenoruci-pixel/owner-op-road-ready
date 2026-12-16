'use client';
import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {chicagoDay,formatDay,moveDay,weekStart} from './financials.js';
import {usd} from './portalData.js';
import {freightWeek,currentFreightWeek} from './freightWeek.js';
import {settlementOverview} from './settlementOverview.js';
import CompanyFreightDocuments from './CompanyFreightDocuments.jsx';
import CompanyFreightPayment,{readFreightPayment,RecordedFreightWeek} from './CompanyFreightPayment.jsx';
import CompanyWeekDelivery from './CompanyWeekDelivery.jsx';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import s from './freightWeek.module.css';

const kinds={other:'Deduction',advance:'Advance',eld:'ELD · monthly provider bill',drug_test:'Drug test',credit:'Credit'};
const date=day=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'));
const cents=value=>{
  const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  return m?Number(m[1])*100+Number((m[2]||'').padEnd(2,'0')):null;
};
const cost=v=>v?'−'+usd(v):usd(0);
const uniqueRef=value=>value.trim().replace(/\s+/g,' ').toLowerCase();
const amountText=n=>(n/100).toFixed(2);
function validate(data,id,week){
  if(data?.operator_id!==id||data.week_start!==week||!Number.isSafeInteger(data.revision)||
    !/^[0-9a-f]{64}$/.test(data.source_hash)||!Array.isArray(data.schedules)||!Array.isArray(data.extras))
    throw Error('Refresh to check this driver and week.');
  return data;
}
async function readWeek(client,id,week){
  const [statement,work]=await Promise.all([
    client.rpc('rr_company_freight_week',{p_operator_id:id,p_week:week}),
    client.rpc('rr_lease_week_load_preview',{p_operator_id:id,p_week:week}),
  ]);
  if(statement.error)throw Error('Could not check the settlement. Reopen it as the carrier owner.');
  const checked=validate(statement.data,id,week);
  if(checked.eligible&&['paid','issued'].includes(checked.status)){
    const recorded=await readFreightPayment(client.networkClient||client,checked);
    return {...checked,recorded};
  }
  // Pending assignments are display-only. The recorded source_hash, ledger,
  // billable loads and settlement amounts are never changed by this preview.
  return {...checked,pendingLoads:!work.error&&Array.isArray(work.data)?
    work.data.filter(l=>l.week_stage!=='delivered'):[]};
}

function WithHistory({children}){
  return children?<details className={s.history}><summary>Statement history &amp; ledger</summary>{children}</details>:null;
}

function WeekDocuments({raw}){
  return raw.loads?.length||raw.receipts?.length?<CompanyFreightDocuments raw={raw}/>:null;
}

export default function CompanyFreightWeek({operator,viewerId,initialWeek,startingWeek,children}){
  if(!operator||!viewerId||viewerId!==operator.carrier_user_id||operator.workspace_kind!=='leased')return children??null;
  return <Weekly key={operator.id+':'+(initialWeek||startingWeek||'')} operator={operator} initialWeek={initialWeek} startingWeek={startingWeek}>{children}</Weekly>;
}

function Weekly({operator,initialWeek,startingWeek,children}){
  const client=usePortalClient(),id=operator.id;
  const [now,tick]=useState(()=>new Date()),thisWeek=currentFreightWeek(now),lastWeek=moveDay(thisWeek,-7);
  // Default to the current open Chicago freight period on every day,
  // including Saturday. The previous week remains accessible explicitly.
  // A dashboard shortcut chooses a week without pinning the ledger to a draft.
  const [week,setWeek]=useState(()=>initialWeek||(startingWeek&&startingWeek<=thisWeek?startingWeek:thisWeek));
  const [pending,setPending]=useState(true),[error,setError]=useState(''),[raw,setRaw]=useState(null);
  const [retry,reload]=useState(0),[changed,change]=useState(false),[busy,setBusy]=useState(false);
  const [receipt,setReceipt]=useState(null),[historyVersion,refreshHistory]=useState(0);
  useEffect(()=>{
    // Align the display with the next minute, including Monday noon CT.
    let timer;
    const update=()=>{
      clearTimeout(timer);
      tick(new Date());
      timer=setTimeout(update,60000-Date.now()%60000);
    };
    update();
    document.addEventListener('visibilitychange',update);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',update);};
  },[]);
  useEffect(()=>{
    let live=true;
    setPending(true);setError('');setRaw(null);
    readWeek(client,id,week).then(v=>{if(live)setRaw(v);}).catch(e=>{if(live)setError(e.message);})
      .finally(()=>{if(live)setPending(false);});
    return ()=>{live=false;};
  },[client,id,week,retry]);
  function pick(next){
    if(busy||next>thisWeek||next<'2000-01-03'||changed&&!window.confirm('Discard your unsaved settlement edits?'))return;
    change(false);setReceipt(null);setPending(true);setRaw(null);setWeek(next);reload(v=>v+1);
  }
  function onRefresh(result){
    setReceipt(result);setPending(true);setRaw(null);reload(v=>v+1);refreshHistory(v=>v+1);
  }
  const draft=raw?.eligible&&raw.status==='draft';
  // In a focused review the child controls belong only to the original draft.
  const history=initialWeek&&(!draft||initialWeek!==week)?null:children;
  const mismatch=receipt?.paidOn&&(raw?.recorded?.paidOn!==receipt.paidOn||raw.recorded.netCents!==receipt.netCents);
  // Newly invited owner-operators see this weekly screen before their first load.
  // No payable freight is inferred while their rate confirmation is missing.
  return <>
    <section className={s.week} aria-label="Weekly settlement" data-operator-update-pending={busy||changed||undefined}>
      <header className={s.heading}><h3>Weekly settlement</h3>
        <button type="button" className={s.link} disabled={busy||pending} onClick={()=>pick(week)}>Refresh</button>
      </header>
      <div className={s.nav}>
        <button type="button" disabled={busy||pending} onClick={()=>pick(moveDay(week,-7))} aria-label="Previous week">‹</button>
        <label><strong>{date(week)} – {date(moveDay(week,week>='2026-12-14'?7:6))}, {moveDay(week,week>='2026-12-14'?7:6).slice(0,4)}</strong>
          <span>{week>='2026-12-14'?'Monday cutoff · Noon Chicago':'Mon – Sun · Chicago time'}</span>
          <input aria-label="Choose a day in the settlement week" value={week} type="date" min="2000-01-03" max={chicagoDay(now)}
            disabled={busy||pending} onChange={e=>{if(e.target.value)pick(e.target.value===chicagoDay(now)?thisWeek:weekStart(e.target.value));}}/>
        </label>
        <button type="button" disabled={busy||pending||week>=thisWeek} onClick={()=>pick(moveDay(week,7))} aria-label="Next week">›</button>
      </div>
      <div className={s.presets}>{[[lastWeek,'Last week'],[thisWeek,'This week']].map(([k,name])=>
        <button type="button" key={k} disabled={busy||pending} aria-pressed={week===k} onClick={()=>week!==k&&pick(k)}>{name}</button>)}</div>
      {receipt?.error&&raw?.status!=='paid'&&<p role="alert">{receipt.error}</p>}
      {pending?<p role="status">Matching deliveries and receipts…</p>:
        mismatch?<p role="alert">Payment recorded. Tap Refresh to verify the updated statement before continuing.</p>:
        error?<p role="alert">{error}</p>:
        draft?<Review key={week+':'+retry} client={client} raw={raw} active={week>=thisWeek} change={change} busy={busy} setBusy={setBusy}
            onRefresh={onRefresh} onSave={fresh=>{change(false);setRaw(fresh);}}/>:
        raw?.recorded?<><RecordedFreightWeek raw={raw} client={client} busy={busy} setBusy={setBusy} onRefresh={onRefresh}/>
          <WeekDocuments raw={raw}/></>:
          <p role="status">{raw?.eligible?'This statement is locked. See the recorded statement.':'No verified FirstLine freight assigned to this driver yet. Assign a rate confirmation to start the same weekly calculation. Insurance and fuel remain specific to each owner-operator.'}</p>}
    </section>
    <React.Fragment key={historyVersion}>{draft?<WithHistory>{history}</WithHistory>:history}</React.Fragment>
  </>;
}

function Records({title,count,total,lines,positive=false,expanded=false}){
  return <details className={s.records} open={expanded||undefined}>
    <summary><b>{title} <small>{count}</small></b><strong data-credit={positive}>{total}</strong></summary>
    {!lines.length&&<p>No items this week.</p>}
    {lines.map((r,i)=><div className={s.row} key={i}><div><b>{r.label}</b><small>{r.date&&date(r.date)+' · '}{r.detail}</small></div>
      <span>{r.amountCents<0?cost(-r.amountCents):usd(r.amountCents)}</span></div>)}
  </details>;
}

function SettlementCalculation({m,extras,active}){
  const {rows,netCents}=settlementOverview(m,extras);
  return <section className={s.calculation} aria-label="How the weekly check is calculated">
    <header><h4>How your check is calculated</h4>
      <small>Every amount comes from the recorded loads and charges.</small></header>
    <div className={s.calculationRows}>
      {rows.map(item=><div className={s.calcRow} key={item.id}>
        <div><b>{item.label}</b><small>{item.note}</small></div>
        <strong data-sign={item.cents>0?'plus':item.cents<0?'minus':'zero'}>
          {item.cents>0?'+'+usd(item.cents):item.cents<0?cost(-item.cents):usd(0)}
        </strong>
      </div>)}
    </div>
    <div className={s.finalRow}><div><b>Estimated driver check</b>
      <small>{active?'Draft until the Monday accounting cutoff':'Draft · Payment not recorded'}</small></div>
      <strong>{usd(netCents)}</strong></div>
  </section>;
}

function Review({client,raw,active,change,setBusy,busy,onSave,onRefresh}){
  const [edits,edit]=useState({}),[modal,setModal]=useState(''),[error,fail]=useState(''),[note,notice]=useState('');
  const [pdf,show]=useState(null),locked=useRef(false);
  const dirty=Object.keys(edits).length>0,extras=edits.extras??raw.extras;
  let m;
  try{m=freightWeek(raw,edits);}catch{return <p role="alert">Check source amounts and refresh this week before continuing.</p>;}
  const entries=(...kinds)=>m.lines.filter(r=>kinds.includes(r.kind));
  const scheduled=raw.schedules;
  // A new ELD cost is recorded against the actual monthly provider invoice.
  // Preserve any pre-existing contractual weekly ELD schedule unchanged.
  const existingEldSchedule=scheduled.some(item=>item.kind==='eld');
  const editableWeeklyKinds=existingEldSchedule?['insurance','eld']:['insurance'];
  const monthlyEldCents=extras.filter(item=>item.kind==='eld')
    .reduce((sum,item)=>sum+Number(item.amount_cents||0),0);
  const stale=raw.saved_hash&&raw.source_hash!==raw.saved_hash;
  const blocked=m.blockers.length>0;
  const activity=Boolean(m.loadCount||m.fuelCount||extras.length||raw.ledger.some(e=>e.status!=='VOID'));
  const hasActivity=activity||Boolean(raw.revision);
  function adjust(next){
    edit(next);change(Boolean(Object.keys(next).length));setModal('');notice('');fail('');
  }
  function editor(next){setModal(next);fail('');notice('');}
  async function checkedWeek(expected){
    const fresh=await readWeek(client,expected.operator_id,expected.week_start);
    if(fresh.source_hash!==expected.source_hash||fresh.revision!==expected.revision||fresh.status!=='draft'||!fresh.eligible)
      throw Error('This week changed. Refresh and review the updated amounts.');
    return fresh;
  }
  async function saveDraft(source){
    const {data,error}=await client.rpc('rr_company_save_freight_week',{
      p_operator_id:source.operator_id,p_week:source.week_start,p_revision:source.revision,p_source_hash:source.source_hash,
      p_extras:extras,p_insurance_cents:edits.insuranceCents??null,p_eld_cents:existingEldSchedule?edits.eldCents??null:null,
    });
    if(error)throw Error(({40001:'The week changed. Refresh before saving.',23505:'This reference was used before. Check the original charge.'})[error.code]||
      (error.code==='22023'?error.message:'Could not confirm the save. Refresh this week before retrying.'));
    const v=validate(data,source.operator_id,source.week_start);
    if(!v.eligible||v.status!=='draft'||v.saved_hash!==v.source_hash||!v.revision||v.revision<source.revision)
      throw Error('Refresh to verify the saved draft.');
    onSave(v);adjust({});notice('Draft saved · No payment issued');
    return v;
  }
  async function act(action){
    const generate=action==='generate';
    if(locked.current||busy||generate&&(dirty||blocked||!activity))return;
    locked.current=true;setBusy(true);fail('');notice('');
    try{
      if(action==='save'){
        await saveDraft(raw);
        return;
      }
      const {buildWeeklyStatement,buildDriverStatement}=await import('./weeklyStatementPreview.js');
      let fresh=await checkedWeek(raw);
      const open=fresh.week_start>=currentFreightWeek();
      // A tap labelled as an open-week preview must never save, even at rollover.
      if(generate&&active!==open)throw Error('The week rolled over. Refresh to review the cutoff.');
      if(generate&&!open&&(!fresh.revision||fresh.saved_hash!==fresh.source_hash)){
        if(freightWeek(fresh).blockers.length)throw Error('Review the settlement holds before generating.');
        const saved=await saveDraft(fresh);
        fresh=await checkedWeek(saved);
        if(fresh.saved_hash!==fresh.source_hash)throw Error('Refresh to verify the saved draft.');
      }
      const snapshot=freightWeek(fresh);
      if(generate&&snapshot.blockers.length)throw Error('Review the settlement holds before generating.');
      if(open)snapshot.warnings.unshift('Week still open. New deliveries and fuel receipts can change the amount.');
      const file=action==='driver'?await buildDriverStatement(snapshot,open):
        await buildWeeklyStatement({...snapshot,status:open||!fresh.revision?'Preview':'Draft'});
      show(file);
    }catch(e){fail(e.message||'Could not check this week. Refresh and try again.');}
    finally{locked.current=false;setBusy(false);}
  }
  return <>
    <div className={s.net} data-hold={blocked||m.netCents<=0}>
      <div><b>{blocked?'Partial balance':m.netCents<0?'Balance to review':'Estimated net pay'}</b>
        <small>{dirty?'Unsaved':stale?'Changed':active?'Week open':raw.revision?'Draft saved':'Draft'}</small></div>
      <strong>{usd(m.netCents)}</strong>
      <p>{m.payee} · {date(m.statementDate)}</p>
      <p>{active?'Accounting closes':'Accounting closed'} Monday at {raw.week_start>='2026-12-14'?'noon CT':'midnight CT'}{m.netCents<=0?' · No check due':''}</p>
    </div>
    {!active&&!dirty&&!modal&&!blocked&&m.loadCount>0&&m.netCents>0&&
      <CompanyFreightPayment client={client} raw={raw} netCents={m.netCents}
        busy={busy} setBusy={setBusy} onRefresh={onRefresh}/>}
    <WeekDocuments raw={raw}/>
    <SettlementCalculation m={m} extras={extras} active={active}/>
    {(blocked||m.warnings.length>0)&&<details className={s.alerts} open={blocked||undefined}>
      <summary>{blocked?'Check on hold':'Review details'} · {m.blockers.length+m.warnings.length}</summary>
      {[...m.blockers,...m.warnings].map((w,i)=><p key={i}>{w}</p>)}
    </details>}
    {!modal&&<>
      <button type="button" className={s.primary} disabled={busy||dirty||blocked||!activity} onClick={()=>act('generate')}>
        Generate settlement</button>
      {activity&&!blocked&&<p className={s.caption}>{dirty?'Save or discard edits before generating.':
        active?'Preview only until Monday at noon Chicago time.':'Opens the draft PDF. Changes are saved without sending or paying.'}</p>}
      {error&&<p role="alert">{error}</p>}
    </>}
    <details className={s.fullDetails} aria-label="Load and fuel details">
      <summary><span><b>View load and fuel details</b>
        <small>{m.loadCount} completed loads · {m.fuelCount} fuel receipts · tap to expand</small>
      </span><span className={s.chevron} aria-hidden="true">⌄</span></summary>
      <div className={s.breakdown}>
      <Records title="Completed loads" count={m.loadCount} total={usd(m.grossCents)} lines={entries('load')} positive expanded={m.loadCount<=3}/>
      {!!raw.pendingLoads?.length&&<section className={s.once} aria-label="Assigned and in-transit loads">
        <h4>Assigned / In transit · awaiting delivery</h4>
        <p className={s.caption}>These loads are visible in this driver's week. They enter payable revenue after verified delivery and settlement posting.</p>
        {raw.pendingLoads.map(l=><div className={s.row} key={l.id}>
          <div><b>#{l.load_number} · {l.week_stage==='in_transit'?'In transit':
            l.week_stage==='needs_review'?'Delivery needs review':'Assigned'}</b>
            <small>{l.broker_name} · {l.pickup_address} → {l.delivery_address}</small></div>
          <span>{usd(Number(l.gross_cents))} <small>pending</small></span>
        </div>)}
      </section>}
      <Records title="Carrier fee" total={cost(m.feeCents)} lines={entries('fee')}/>
      <Records title="Fuel" count={m.fuelCount} total={cost(m.fuelCents)} lines={entries('fuel')}/>
      <div className={s.row}><b>Insurance <small>Weekly</small></b><span>{cost(m.insuranceCents)}</span></div>
      <div className={s.row}><b>ELD <small>{existingEldSchedule?'Existing weekly schedule':'Monthly · actual bill only'}</small></b>
        <span>{existingEldSchedule?cost(m.eldCents):monthlyEldCents?cost(monthlyEldCents):'No charge yet'}</span></div>
      <button type="button" disabled={busy} className={s.link} onClick={()=>editor('rates')}>Edit weekly costs</button>
      </div>
    </details>
    {modal==='rates'&&<form className={s.editor} onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget),next={...edits};
      for(const kind of editableWeeklyKinds){
        if(!f.has(kind))continue;
        const val=f.get(kind).trim(),key=kind+'Cents';
        if(val==='')continue;
        const n=cents(val);
        if(n===null||n>100000000){fail('Enter a valid weekly amount.');return;}
        if(n!==m[key])next[key]=n;
      }
      adjust(next);
    }}>
      <h4>Weekly costs</h4><p>Insurance applies weekly from {formatDay(raw.week_start)}. ELD is entered under one-time items when Narta receives the actual monthly bill.</p>
      {editableWeeklyKinds.map(k=>{
        const fixed=scheduled.some(x=>x.kind===k&&x.source==='contract')||raw.ledger.some(l=>l.entry_type===k.toUpperCase()&&l.status!=='VOID');
        return <label key={k}>{k==='eld'?'ELD':'Insurance'} {fixed?'· On file':'· $ per week'}
          <input disabled={fixed} name={k} inputMode="decimal" defaultValue={m[k+'Cents']?amountText(m[k+'Cents']):''} placeholder="0.00"/></label>;
      })}
      <div className={s.actions}><button type="button" onClick={()=>editor('')}>Cancel</button><button className={s.primary}>Apply costs</button></div>
    </form>}
    <section className={s.once}>
      <header className={s.heading}><h4>One-time items</h4><button disabled={busy} type="button" className={s.link} onClick={()=>editor('add')}>+ Add item</button></header>
      {!extras.length&&<p>No extra deductions or credits.</p>}
      {extras.map((x,i)=><div className={s.row} key={x.reference}><div><b>{x.description}</b><small>{x.reference}</small></div>
        <div><span data-credit={x.kind==='credit'}>{x.kind==='credit'?'+'+usd(x.amount_cents):cost(x.amount_cents)}</span>
          <button type="button" className={s.link} aria-label={'Remove '+x.description} disabled={busy} onClick={()=>{
            if(window.confirm('Remove '+x.description+' from this draft?'))adjust({...edits,extras:extras.filter((_,j)=>i!==j)});
          }}>Remove</button></div></div>)}
      {modal==='add'&&<form className={s.editor} onSubmit={e=>{
        e.preventDefault();const f=new FormData(e.currentTarget);
        const kind=f.get('kind'),description=f.get('description').trim(),reference=f.get('reference').trim(),amount_cents=cents(f.get('amount'));
        if(!description||reference.length<3||!amount_cents||amount_cents>100000000){fail('Enter a reason, positive amount and reference of at least 3 characters.');return;}
        if([...extras.map(x=>x.reference),...raw.ledger.map(l=>l.source_reference||'')].some(x=>uniqueRef(x)===uniqueRef(reference))){
          fail('This reference is already on this settlement.');return;
        }
        adjust({...edits,extras:[...extras,{kind,description,reference,amount_cents}]});
      }}>
        <label>Item type<select name="kind">{Object.entries(kinds).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
        <p className={s.caption}>For monthly ELD, enter the exact provider charge only after Narta receives the bill. Use the unique ELD invoice or transaction number; it is deducted once in the selected settlement week.</p>
        <label>Reason<input name="description" required maxLength={160} placeholder="e.g. Tire repair"/></label>
        <label>Amount ($)<input name="amount" required inputMode="decimal" placeholder="0.00"/></label>
        <label>Invoice / transaction reference<input name="reference" required maxLength={120} placeholder="Receipt or unique reference"/></label>
        <div className={s.actions}><button type="button" onClick={()=>editor('')}>Cancel</button><button className={s.primary}>Add to draft</button></div>
      </form>}
    </section>
    {m.extrasCents>0&&<Records title="Extra deductions" lines={entries('deduction').filter(x=>x.label!=='ELD'||!['Weekly','Already recorded'].includes(x.detail))} total={cost(m.extrasCents)}/>}
    {m.creditsCents>0&&<Records title="Credits" lines={entries('credit')} positive total={'+'+usd(m.creditsCents)}/>}
    {modal&&error&&<p role="alert">{error}</p>}{note&&<p className={s.saved} role="status">{note}</p>}
    {!modal&&<>
      {(dirty||stale||!raw.revision&&hasActivity)&&<div className={s.actions}>
        {dirty&&<button type="button" disabled={busy} onClick={()=>adjust({})}>Discard edits</button>}
        <button type="button" className={s.primary} disabled={busy} onClick={()=>act('save')}>{busy?'Checking…':'Save draft'}</button>
      </div>}
      {!dirty&&!stale&&hasActivity&&<button type="button" disabled={busy} className={raw.revision&&!blocked?s.outline:s.primary} onClick={()=>act('preview')}>
        {busy?'Checking…':blocked||m.netCents<=0?'View statement PDF':'Preview check & statement'}</button>}
      {!hasActivity&&!dirty&&<p>No deliveries or fuel recorded for this week.</p>}
      {!dirty&&!stale&&!blocked&&raw.revision>0&&m.lines.length>0&&<CompanyWeekDelivery key={raw.revision}
        client={client} raw={raw} m={m} active={active} busy={busy} setBusy={setBusy} preview={()=>act('driver')}/>}
      <p className={s.caption}>{!raw.revision||dirty||stale?'Save the draft before sharing. ':''}Sharing a draft does not issue a payment.</p>
    </>}
    {pdf&&<CompanyDocumentViewer file={pdf} previewOnly onClose={()=>show(null)}/>}
  </>;
}
