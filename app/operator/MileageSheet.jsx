'use client';

import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {dispatchMileage, estimateLegDetails, loadMileageIndex, ratePerMile} from './tripMileage.js';
import css from './mileageSheet.module.css';

const rounded = miles => Math.round(miles * 10) / 10;
const distance = miles => Number.isFinite(miles)
  ? miles.toLocaleString('en-US', {minimumFractionDigits:1, maximumFractionDigits:1}) : '—';
const address = stop => stop?.address?.trim() || stop?.place?.trim() || '';
function postal(text) {
  if (/\b(?:ref|reference|po|load|dock|door|order|unit)\s*#?\s*\d+$/i.test(text)) return '';
  return text?.trim().match(/(?:^|[\s,])(\d{5})(?:-\d{4})?(?:[\s,]+(?:U\.?S\.?(?:A\.?)?|United States(?: of America)?))?$/i)?.[1] || '';
}
const locationName = text => text?.match(/(?:^|[,\n])\s*([^,\n]+?),\s*[A-Z]{2}(?:[ ,]+\d{5}(?:-\d{4})?)?(?:,\s*(?:US|USA|United States))?$/i)?.[1] || text || 'Unknown';
const dollars = cents => cents == null ? '' : (Number(cents) / 100).toFixed(2);

export function Totals({metrics, cents, showLoadedRate=false}) {
  const {empty,loaded,total}=metrics;
  const loadedRate = showLoadedRate && total == null && loaded > 0;
  return <div className={css.totals} aria-live="polite" aria-atomic="true">
    <span>Empty<b>{distance(empty)}</b></span>
    <span>Loaded<b>{distance(loaded)}</b></span>
    <span>Total mi<b>{distance(total)}</b></span>
    <span>{loadedRate ? 'Per loaded mi' : 'Gross / mi'}<b>{ratePerMile(cents,loadedRate ? loaded : total) || '—'}</b></span>
  </div>;
}

function Method() {
  return <details className={css.method}>
    <summary>How the estimate works</summary>
    <p>Road mileage uses the US freight network between representative ZIP or city points, in stop order. The distance to a specific dock can differ. A rough estimate may use straight-line distance with a road allowance.</p>
    <p>These figures are for planning. They cannot check current access, closures or truck clearances. Check actual miles against the odometer.</p>
    <p>Sources · USDOT Freight Analysis Framework 5 and US Census ZIP and place data.</p>
  </details>;
}

function MileageBreakdown({load, stops, previous, metrics, readings, dispatchNote, switchPage}) {
  const places=[previous || '', ...stops.map(address)];
  const heading = dispatchNote ? 'Trip miles' : readings ? 'Odometer miles' :
    metrics.source==='road' ? 'Estimated road miles' : 'Estimated miles';
  return <>
    <h3>{heading}</h3>
    <Totals metrics={metrics} cents={load.gross_cents} showLoadedRate/>
    {dispatchNote && <p>{dispatchNote}</p>}
    {readings && <p>Odometer readings are saved on this device only.</p>}
    {metrics.loading && <p role="status">Loading mileage estimates…</p>}
    {!metrics.loading && metrics.loaded == null && <p>Loaded miles need a complete set of stops. Enter odometer readings or try the ZIP calculator.</p>}
    {!metrics.loading && metrics.empty == null && <p>Empty miles are unknown. Use Try ZIPs to enter your starting ZIP.</p>}
    {(metrics.source==='coarse' || metrics.source==='mixed') && <p>Some distances may use rough ZIP or city estimates.</p>}
    {places.length > 1 && <div className={css.breakdown}>
      {places.slice(1).map((to,i)=>{
        const from=places[i];
        const value=i ? metrics.legs?.[i-1] : metrics.empty;
        const label=i ? 'Loaded · Est.' : dispatchNote || readings ? 'Empty' : 'Empty · Est.';
        return <div className={css.row} key={i}>
          <div><strong>{locationName(from)} → {locationName(to)}</strong>
            <small>{postal(from) || '—'} → {postal(to) || '—'} · {label}</small></div>
          <b>{value == null ? '—' : distance(value)+' mi'}</b>
        </div>;
      })}
    </div>}
    <button type="button" className={css.primary} onClick={()=>switchPage('zip')}>Try your own ZIPs</button>
    <button type="button" className={css.secondary} onClick={()=>switchPage('odo')}>{readings?'Review':'Enter'} odometer readings</button>
    <Method/>
  </>;
}

function TryZips({load, stops, previous, index, draft, setDraft}) {
  const [fallback,setFallback]=useState(null);
  const [waiting,setWaiting]=useState(!index);
  useEffect(()=>{
    if (index) return;
    let active=true;
    loadMileageIndex().then(value=>{if(active)setFallback(value);},()=>{}).finally(()=>{if(active)setWaiting(false);});
    return ()=>{active=false;};
  },[index]);
  const {zips,same,pay}=draft;
  const lookup=index || fallback;
  const segments=useMemo(()=>zips.slice(1).map((dest,i)=>{
    if (i===0 && same) return {miles:0};
    const from=zips[i];
    if (!lookup || from.length!==5 || dest.length!==5) return {miles:null};
    if (from===dest) return {miles:null,issue:'Same ZIP. Check the odometer for local miles.'};
    const leg=estimateLegDetails(from,dest,lookup);
    return leg.miles == null ? {miles:null,issue:'No mileage available for this pair of ZIPs.'} : leg;
  }),[zips,same,lookup]);
  const empty=segments[0].miles;
  const loaded=segments.slice(1).every(seg=>seg.miles!=null)
    ? rounded(segments.slice(1).reduce((sum,seg)=>sum+seg.miles,0)) : null;
  const total=empty!=null && loaded!=null ? rounded(empty+loaded) : null;
  const validPay=/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?$/.test(pay.trim());
  const cents=validPay ? Math.round(Number(pay.replace(/,/g,''))*100) : null;
  const edit=patch=>setDraft({...draft,...patch});
  const next=useRef(null);
  const added=useRef(false);
  useEffect(()=>{
    if (added.current) next.current?.focus();
    added.current=false;
  },[zips.length]);

  return <>
    <p>Enter ZIPs in stop order to try another trip. Changes here stay separate from your load.</p>
    {zips.map((zip,i)=>{
      const label=i===0?'Empty from':i===1?'Pickup':'Stop '+(i-1);
      const leg=segments[i-1];
      return <React.Fragment key={i}>
        <div className={css.field}>
          <label><span>{label}
            {leg?.miles!=null && <small>{distance(leg.miles)} mi {i===1?'empty':'from prior stop'}</small>}
            {leg?.issue && <small className={css.issue}>{leg.issue}</small>}
          </span><input type="text" inputMode="numeric" autoComplete="off" maxLength={5}
            ref={i===zips.length-1?next:null} aria-label={label+' ZIP'} placeholder="ZIP"
            disabled={!i && same} value={!i && same ? '' : zip}
            onChange={event=>edit({zips:zips.map((v,j)=>i===j?event.target.value.replace(/\D/g,''):v)})}/></label>
          {i>=2 && zips.length>3 && <button type="button" className={css.remove} aria-label={'Remove stop '+(i-1)}
            onClick={()=>edit({zips:zips.filter((_,j)=>i!==j)})}>×</button>}
        </div>
        {i===0 && <label className={css.check}><input type="checkbox" checked={same}
          onChange={event=>edit({same:event.target.checked})}/>Already at pickup · 0 empty miles</label>}
      </React.Fragment>;
    })}
    <div className={css.field}><label>Gross pay ($)<input type="text" inputMode="decimal" maxLength={13}
      autoComplete="off" value={pay} placeholder="Optional" onChange={event=>edit({pay:event.target.value})}/></label></div>
    <div className={css.actions}>
      <button type="button" onClick={()=>{added.current=true;edit({zips:[...zips,'']});}}>+ Add stop</button>
      <button type="button" onClick={()=>setDraft(zipDraft(load,stops,previous))}>Use load ZIPs</button>
      <button type="button" onClick={()=>setDraft({zips:['','',''],same:false,pay:''})}>Clear</button>
    </div>
    <Totals metrics={{empty,loaded,total}} cents={cents}/>
    {pay && !validPay && <p role="alert">Enter dollars and cents, for example 2600.00.</p>}
    {!lookup && <p role="status">{waiting?'Loading mileage estimates…':'ZIP estimates are unavailable. Reconnect and try again.'}</p>}
    {loaded!=null && empty==null && <p>Enter the starting ZIP or confirm you are at pickup for total miles and gross per mile.</p>}
    <p>{segments.some(s=>s.source==='coarse')?'Includes a rough distance estimate.':'Distances are estimates.'}</p>
    <Method/>
  </>;
}

function Odometer({load, values, setValues, readings, dispatchNote, onApply, onClose}) {
  const [error,setError]=useState(false);
  const complete=values.every(v=>v.trim().length>0);
  const valid=values.every(v=>/^(?:\d{1,8}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d)?$/.test(v.trim()));
  const [start,pickup,end]=values.map(v=>Number(v.replace(/,/g,'')));
  const ordered=pickup>=start && end>pickup;
  const ready=valid && ordered;
  const empty=ready ? rounded(pickup-start) : null;
  const loaded=ready ? rounded(end-pickup) : null;
  const total=ready ? rounded(end-start) : null;
  function save(next) {
    if (onApply(next)) onClose();
    else setError(true);
  }
  return <>
    <p>Use one truck’s readings in miles. Only include this trip, from the start of the empty drive to the last delivery.</p>
    {['Start of empty drive','At first pickup','At final delivery'].map((label,i)=>
      <div className={css.field} key={label}><label>{label}<input type="text" inputMode="decimal" placeholder="Miles"
        maxLength={13} autoComplete="off" value={values[i]} onChange={event=>{
          setError(false);
          setValues(values.map((v,j)=>i===j?event.target.value:v));
        }}/></label></div>)}
    <Totals metrics={{empty,loaded,total}} cents={load.gross_cents}/>
    {complete && !ready && <p role="alert">{!valid?'Use miles with up to one decimal place.':'Pickup must be at or after the start. Final delivery must be higher than pickup.'}</p>}
    {dispatchNote && <p>{dispatchNote}</p>}
    <p>{onApply && !dispatchNote ? 'Save on this device only. ' : 'Preview only. '}This calculator leaves your logbook and settlements unchanged.</p>
    {error && <p role="alert">Could not update miles on this device. Your readings are still here.</p>}
    {onApply && !dispatchNote && <button type="button" className={css.primary} disabled={!ready}
      onClick={()=>save([start,pickup,end])}>Use these miles</button>}
    {onApply && readings && <button type="button" className={css.secondary} onClick={()=>save(null)}>Remove saved readings</button>}
  </>;
}

function zipDraft(load,stops,previous) {
  const zips=[postal(previous),...stops.map(s=>postal(address(s)))];
  while (zips.length<3) zips.push('');
  return {zips,same:false,pay:dollars(load.gross_cents)};
}

export default function MileageSheet({load,stops=[],previous,metrics,readings,onApply,onClose}) {
  const dialog=useRef(null);
  const [page,setPage]=useState('load');
  const [draft,setDraft]=useState(()=>zipDraft(load,stops,previous));
  const [values,setValues]=useState(()=>readings?.map(String) || ['','','']);
  const saved=dispatchMileage(load,stops);
  const priority=[saved.empty!=null && 'empty',saved.loaded!=null && 'loaded'].filter(Boolean).join(' and ');
  const dispatchNote=priority ? 'Dispatch figures take priority for '+priority+' miles.' : '';
  useEffect(()=>{
    const element=dialog.current;
    element.showModal();
    return ()=>element.close();
  },[]);
  function switchPage(value) {
    setPage(value);
    dialog.current.scrollTop=0;
  }
  if (typeof document==='undefined') return null;
  return createPortal(<dialog ref={dialog} aria-label="Mileage calculator" className={css.sheet}
    data-operator-update-pending="true" onCancel={event=>{event.preventDefault();onClose();}}
    onClick={event=>event.stopPropagation()}>
    <div className={css.top}>
      <div className={css.heading}><span>MYLOAD {load.load_number && ' · #'+load.load_number}</span>
        <button type="button" aria-label="Close mileage calculator" onClick={onClose}>×</button></div>
      <h2>Mileage calculator</h2>
      <div className={css.tabs} role="group" aria-label="Mileage tools">
        {[['load','This load'],['zip','Try ZIPs'],['odo','Odometer']].map(([key,title])=>
          <button key={key} type="button" aria-pressed={page===key} onClick={()=>switchPage(key)}>{title}</button>)}
      </div>
    </div>
    {page==='load' && <MileageBreakdown {...{load,stops,previous,metrics,readings,dispatchNote,switchPage}}/>}
    {page==='zip' && <TryZips {...{load,stops,previous,draft,setDraft}} index={metrics.index}/>}
    {page==='odo' && <Odometer {...{load,readings,values,setValues,dispatchNote,onApply,onClose}}/>}
  </dialog>,document.body);
}
