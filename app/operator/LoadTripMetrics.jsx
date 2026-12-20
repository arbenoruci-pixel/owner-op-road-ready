'use client';

import {useState,useEffect} from 'react';
import {dispatchMileage,ratePerMile} from './tripMileage.js';
import useTripMiles from './useTripMiles.js';
import {useEmptyFrom,EmptyFromSheet} from './EmptyFrom.jsx';
import MileageSheet from './MileageSheet.jsx';
import css from './loadOverview.module.css';

const tenth = n => Math.round(n*10)/10;
const display = value => value==null ? '—' : value.toLocaleString('en-US',{maximumFractionDigits:1});
const emptyStops = [];
// Version the readings without storing a second copy of route addresses.
function keyFor(stops,previous) {
  const route=JSON.stringify([previous || '',...stops.map(s=>[s.kind,s.address||s.place])]);
  let a=2166136261, b=5381;
  for (let i=0;i<route.length;i++) {
    a=Math.imul(a^route.charCodeAt(i),16777619);
    b=Math.imul(b,33)^route.charCodeAt(i);
  }
  return (a>>>0).toString(36)+'-'+(b>>>0).toString(36);
}

// Values are local to one load and route. Never use logbook readings or change dispatch/settlement records.
export function useLoadOverview(load,route,previous,enabled,readOnly) {
  const stops=enabled && route?.length ? route : emptyStops;
  const origin=useEmptyFrom(load,stops,previous);
  const start=origin?.zip || previous;
  const calculated=useTripMiles(load,stops,start);
  const [sheet,setSheet]=useState(false);
  const [saved,setSaved]=useState(null);
  const dispatched=dispatchMileage(load,stops);
  const editable=!!(load.operator_id && load.id && stops.length>1 && !readOnly &&
    dispatched.loaded==null && dispatched.empty==null);
  const key=editable ? 'myload-mileage:v1:'+load.operator_id+':'+load.id : null;
  const revision=editable?keyFor(stops,previous):null;
  useEffect(()=>{
    if(!key)return;
    try {
      const item=JSON.parse(window.localStorage.getItem(key));
      const a=item?.readings;
      if (item?.revision===revision && Array.isArray(a) && a.length===3 &&
        a.every(v=>Number.isFinite(v)&&v>=0) && a[0]<=a[1] && a[1]<a[2]) setSaved({...item,key});
      else setSaved(null);
    } catch {setSaved(null);}
  },[key,revision]);
  const readings=key && saved?.key===key && saved.revision===revision?saved.readings:null;
  function apply(values) {
    if(!key)return false;
    const item=values?{revision,readings:values}:null;
    try {
      if(item)window.localStorage.setItem(key,JSON.stringify(item));
      else window.localStorage.removeItem(key);
      setSaved(item ? {...item,key}:null);
      return true;
    } catch {return false;}
  }
  const metrics=readings ? {...calculated, empty:tenth(readings[1]-readings[0]),loaded:tenth(readings[2]-readings[1]),
    total:tenth(readings[2]-readings[0]),source:'odometer',cityEstimate:false,loading:false} : calculated;
  const close=()=>setSheet(false);
  const dialog=enabled && sheet && (sheet==='origin' && origin
    ? <EmptyFromSheet key={load.id} {...{load,stops,previous,origin,metrics,readings,close}}/>
    : <MileageSheet key={load.id} load={load} stops={stops} previous={start}
        metrics={metrics} readings={readings} onApply={editable?apply:undefined} onClose={close}/>);
  return {metrics,dialog,origin,editOrigin:()=>setSheet('origin'),open:()=>setSheet('miles')};
}

export default function LoadTripMetrics({load,overview,gross,main,onDetails,renderRatePrice}) {
  const {metrics,open,dialog,origin,editOrigin}=overview;
  const {empty,loaded,total,source,loading}=metrics;
  const basis=total??loaded;
  const rate=ratePerMile(load.gross_cents,basis);
  const share=ratePerMile(load.operator_share_cents,basis);
  const price=(gross||'Pending').replace(/\.00$/,'');
  const amount=<strong data-wide={price.length>6 || undefined}>{price}</strong>;
  const mi=n=><b data-long={display(n).length>5||undefined}>{display(n)}{n!=null&&<> <span>mi</span></>}</b>;
  return <section className={css.hero} data-main={main||undefined} aria-label="Trip estimate">
    {main && <div className={css.scene}>
      {renderRatePrice ? <div className={css.priceGroup}>
        {renderRatePrice({
          className:css.earnings,
          ariaLabel:'Load gross '+price+' · Open Rate Con PDF',
          label:<>
            <span>Load gross <svg aria-hidden="true" width="13" height="15" viewBox="0 0 16 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <path d="M2 1h7l5 5v11H2zM9 1v5h5M5 10h6M5 13h5"/>
            </svg></span>
            {amount}
          </>,
        })}
        <button type="button" className={css.detailsLink} onClick={onDetails}>Load details ›</button>
      </div> : <button type="button" className={css.earnings} onClick={onDetails}>
        <span>Load gross</span>
        {amount}
        <span>Load details ›</span>
      </button>}
    </div>}
    <button className={css.metrics} type="button" aria-label="Miles · Open mileage calculator" aria-haspopup="dialog" onClick={open}>
      <span>Empty{mi(empty)}</span>
      <span>Loaded{mi(loaded)}</span>
      <span>{source==='odometer'?'Actual':source==='dispatch'?'Total':'Est. total'}{mi(total)}</span>
      <span>{total==null?'Gross / loaded mi':'Gross / mi'}<b data-long={rate?.length>6||undefined}>{rate||'—'}</b></span>
    </button>
    {origin && <button type="button" className={css.originButton} onClick={editOrigin} aria-haspopup="dialog">
      <span><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
        <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/>
      </svg>Empty from</span>
      <b>{origin.failed?'Check ZIP':!origin.ready?'Loading…':origin.from}</b>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="m4 16-1 5 5-1L21 7l-4-4L4 16Zm10-10 4 4"/>
      </svg>
    </button>}
    <button type="button" className={css.basis} aria-haspopup="dialog" onClick={open}>
      <span>{loading?'Calculating…':source==='odometer'?'Odometer · This device':source==='dispatch'?'Dispatch miles':
        loaded==null?'Mileage incomplete':source==='coarse'?'Rough city estimate':source==='mixed'?'Mixed mileage estimate':'Road estimate'}
        {!loading && empty==null && loaded!=null?' · Empty unknown':''}</span>
      <strong>Miles ›</strong>
    </button>
    {share && Number(load.operator_share_cents)!==Number(load.gross_cents) &&
      <div className={css.share}>Your share / {total==null?'loaded':'all'} mi <b>{share}</b> before expenses</div>}
    {dialog}
  </section>;
}
