'use client';

import {useEffect,useState} from 'react';
import {loadMileageIndex,needsMileageIndex,ratePerMile,tripMileage} from './tripMileage.js';
import css from './trainingLoadCard.module.css';

export default function LoadTripMetrics({load,stops,previous}) {
  const [index,setIndex]=useState(null);
  const needsIndex=needsMileageIndex(load,stops,previous);
  useEffect(()=>{
    if (!needsIndex) return;
    let active=true;
    const refresh=()=>loadMileageIndex().then(data=>{if(active && data)setIndex(data);});
    refresh();
    globalThis.addEventListener?.('online',refresh);
    return ()=>{active=false;globalThis.removeEventListener?.('online',refresh);};
  },[needsIndex]);
  const {loaded,empty,total,cityEstimate}=tripMileage(load,stops || [],previous,index);
  const denominator=total ?? loaded;
  const basis=total!==null ? 'all' : 'loaded';
  const grossRate=ratePerMile(load.gross_cents,denominator);
  const shareRate=ratePerMile(load.operator_share_cents,denominator);
  const missingRoute=index && stops?.length && loaded===null;
  const miles=value=>value===null ? (missingRoute?'Unavailable':'Pending') : value.toLocaleString('en-US')+' mi';
  return <section className={css.tripMetrics} aria-label="Trip estimate">
    <div><small>{total!==null ? 'Est. trip miles' : 'Est. loaded miles'}</small><strong>{miles(denominator)}</strong></div>
    <div><small>Gross / {basis} mi</small><strong>{grossRate || (missingRoute?'—':'Pending')}</strong></div>
    {missingRoute ? <p>Check each stop’s ZIP or enter trip miles in dispatch.</p> :
      <p>{miles(loaded)} loaded · {empty===null ? 'Empty miles unknown' : miles(empty)+' empty'}</p>}
    {shareRate && Number(load.operator_share_cents)!==Number(load.gross_cents) &&
      <p>Your share / {basis} mi <b>{shareRate}</b> before expenses</p>}
    {!missingRoute && cityEstimate && <small className={css.tripBasis}>Estimated by ZIP or city, in stop order</small>}
  </section>;
}
