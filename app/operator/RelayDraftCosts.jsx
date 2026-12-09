'use client';

import {useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {money} from './Step3Workspace.jsx';
import {draftCostAttempt,extraRows,extraTotals,mergeDraftExtras,relayExtraKinds,requestDraftCosts,reviewedExtras,sameExtras} from './relayDraftCosts.js';
import css from './relayDraftCosts.module.css';

export default function RelayDraftCosts({operatorId,reportId,driverName,open=false,onSaved}){
  const client=usePortalClient();
  const [expanded,setExpanded]=useState(open),[model,setModel]=useState(null),[rows,setRows]=useState([]);
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [blocked,setBlocked]=useState(''),[latest,setLatest]=useState(null),[removed,setRemoved]=useState(null);
  const request=useRef(null),lock=useRef(false),alive=useRef(true),section=useRef(null);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useEffect(()=>{if(open)setExpanded(true);},[open]);
  useEffect(()=>{
    if(!expanded || model || lock.current)return;
    void load();
  },[expanded]);

  let extras=null,totals=null,validation='';
  try{extras=reviewedExtras(rows);if(model?.editable)totals=extraTotals(model.base,extras);}catch(cause){validation=cause.message;}
  const dirty=!!(model?.editable && (extras?sameExtras(extras,model.extras)===false:true));
  const frozen=!!busy || !!blocked;
  let merged=null,mergeError='';
  if(latest?.editable && extras){
    try{merged=mergeDraftExtras(model.extras,extras,latest.extras);}catch(cause){mergeError=cause.message;}
  }

  async function load(check=false){
    if(lock.current)return;
    lock.current=true;setBusy('Checking saved draft…');setError('');
    try{
      const result=await requestDraftCosts(client,operatorId,reportId);
      if(!alive.current)return;
      if(check && result.editable && request.current && sameExtras(result.extras,request.current.body.extras)){
        setModel(result);setRows(extraRows(result.extras));setBlocked('');setLatest(null);request.current=null;
        setNotice('Saved draft verified.');onSaved?.(result);return;
      }
      if(check && dirty){setLatest(result);setBlocked(result.editable?'stale':'locked');return;}
      setModel(result);setRows(result.editable?extraRows(result.extras):[]);setBlocked('');setLatest(null);request.current=null;
    }catch(cause){if(alive.current)setError(cause.message || 'Could not load this draft. Try again.');}
    finally{lock.current=false;if(alive.current)setBusy('');}
  }
  function edit(id,changes){
    if(frozen)return;
    setRows(previous=>previous.map(row=>row.id===id?{...row,...changes}:row));setError('');setNotice('');
  }
  function add(){
    if(frozen || rows.length>=20)return;
    setRows(previous=>[...previous,{id:crypto.randomUUID(),kind:'other',description:'',amount:'',reference:''}]);
    setError('');setNotice('');
  }
  async function save(){
    if(lock.current || !model?.editable || !extras || !dirty || (blocked && blocked!=='unknown'))return;
    const attempt=draftCostAttempt(model,extras,request.current);request.current=attempt;
    lock.current=true;setBusy('Saving draft and PDF…');setError('');setNotice('');
    try{
      const result=await requestDraftCosts(client,operatorId,reportId,attempt.body);
      if(!sameExtras(result.extras,extras))throw Error('The saved items could not be verified. Check the draft before trying another change.');
      if(!alive.current)return;
      setModel(result);setRows(extraRows(result.extras));setBlocked('');setLatest(null);setRemoved(null);request.current=null;
      setNotice('✓ Draft costs saved. Settlement PDF updated.');onSaved?.(result);
    }catch(cause){
      if(!alive.current)return;
      if(['stale','locked','duplicate'].includes(cause.code))setBlocked(cause.code);
      else if(!cause.status || cause.status>=500)setBlocked('unknown');
      setError(cause.message || 'Could not confirm the save. Your entered items are still here.');
    }finally{lock.current=false;if(alive.current)setBusy('');}
  }
  function useLatest(keep){
    if(!latest || busy || (keep && !merged))return;
    setModel(latest);setLatest(null);setBlocked('');request.current=null;setRemoved(null);
    setRows(latest.editable?extraRows(keep?merged:latest.extras):[]);
    setError('');setNotice(keep?'Saved changes and your entered items are combined. Review every item and the revised net before saving.':'Saved draft reloaded.');
  }

  if(!expanded)return <button type="button" onClick={()=>setExpanded(true)}>Edit draft costs</button>;
  return <section ref={section} className={css.editor} aria-label="Draft additional costs" data-operator-update-pending={dirty || !!busy || undefined}>
    <header className={css.header}><h3>Additional costs &amp; credits</h3>
      {!dirty && <button type="button" disabled={!!busy} onClick={()=>setExpanded(false)}>Close</button>}
    </header>
    <small>{driverName || 'This driver'} · One-time items for this settlement.</small>
    {busy && <p role="status">{busy}</p>}
    {!model && !busy && <button type="button" onClick={()=>load()}>Retry loading draft</button>}
    {model?.editable===false && <p role="status">{model.reason}</p>}
    {model?.editable && <>
      <p>Add an ELD setup charge, drug test, advance, deduction or credit. Review the new driver pay before saving.</p>
      <div className={css.items}>{rows.map((row,index)=><fieldset className={css.item} disabled={frozen} key={row.id}>
        <legend>Item {index+1}</legend>
        <label>Type<select aria-label={'Type for item '+(index+1)} value={row.kind} onChange={event=>edit(row.id,{kind:event.target.value})}>
          {Object.entries(relayExtraKinds).map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}
        </select></label>
        <label>Description<input aria-label={'Description for item '+(index+1)} value={row.description} maxLength={160}
          placeholder={row.kind==='eld'?'ELD device setup':'What is this item for?'} onChange={event=>edit(row.id,{description:event.target.value})}/></label>
        <label>Amount ($)<input aria-label={'Amount for item '+(index+1)} inputMode="decimal" autoComplete="off" value={row.amount}
          placeholder="0.00" onChange={event=>edit(row.id,{amount:event.target.value})}/></label>
        <label>Reference <small>Optional receipt or reference number</small><input aria-label={'Reference for item '+(index+1)} value={row.reference} maxLength={120}
          onChange={event=>edit(row.id,{reference:event.target.value})}/></label>
        <small>{row.kind==='credit'?'Adds to driver pay.':'Deducts from driver pay.'}</small>
        <button type="button" className={css.remove} aria-label={'Remove item '+(index+1)} onClick={()=>{
          setRemoved({row,index});setRows(previous=>previous.filter(item=>item.id!==row.id));setNotice('');
        }}>Remove item</button>
      </fieldset>)}</div>
      {!rows.length && <p>No additional items.</p>}
      <div className={css.actions}>
        <button type="button" disabled={frozen || rows.length>=20} onClick={add}>+ Add item</button>
        {removed && <button type="button" disabled={frozen || rows.length>=20} onClick={()=>{
          setRows(previous=>{const next=[...previous];next.splice(Math.min(removed.index,next.length),0,removed.row);return next;});setRemoved(null);
        }}>Undo removal</button>}
      </div>
      <dl className={css.totals}>
        <div><dt>Net before additional items</dt><dd>{money(model.base.netCents)}</dd></div>
        <div><dt>Additional deductions</dt><dd>{totals?money(-totals.deductions):'—'}</dd></div>
        <div><dt>Additional credits</dt><dd>{totals?money(totals.credits):'—'}</dd></div>
        <div className={css.net}><dt>Revised driver pay</dt><dd>{totals?money(totals.net):'—'}</dd></div>
      </dl>
      {validation && <small>{validation}</small>}
      {blocked && <div className={css.preserved}>
        <p className={css.notice}>{blocked==='unknown'?'Save status is unconfirmed. Your entered items are preserved. Retry the same save or check the saved draft.':'The saved draft needs another review. Your entered items are preserved below.'}</p>
        <button type="button" disabled={!!busy} onClick={()=>load(true)}>Check saved draft</button>
        {latest && <>
          <p>{latest.editable?'The current saved draft has '+latest.extras.length+' additional items and '+money(latest.netCents)+' driver pay.':latest.reason}</p>
          {latest.editable && <>
            <strong>Currently saved items</strong>
            {latest.extras.length?<ul>{latest.extras.map(row=><li key={row.id}>{row.description} · {money(row.kind==='credit'?row.amountCents:-row.amountCents)}{row.reference?' · '+row.reference:''}</li>)}</ul>:<p>No saved additional items.</p>}
            {mergeError && <p role="alert">{mergeError} Your entered items remain visible above.</p>}
            <button type="button" disabled={!!busy || !merged} onClick={()=>useLatest(true)}>Merge my changes with saved items</button>
          </>}
          <button type="button" disabled={!!busy} onClick={()=>useLatest(false)}>Use saved items · discard my edits</button>
        </>}
      </div>}
      <div className={css.actions}><button type="button" className={css.primary} disabled={!!busy || !dirty || !totals || (blocked && blocked!=='unknown')} onClick={save}>
        {busy || (blocked==='unknown'?'Retry same save':'Save draft costs')}
      </button></div>
    </>}
    {error && <p className={css.error} role="alert">{error}</p>}
    {notice && <p className={css.notice} role="status">{notice}</p>}
  </section>;
}
