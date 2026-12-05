'use client';

import {useEffect,useState} from 'react';
import {cityIndex,dispatchMileage,ratePerMile,tripMileage} from './tripMileage.js';
import css from './trainingLoadCard.module.css';

let indexPromise;
function loadIndex() {
  indexPromise ??= import('../../scripts/v110421/censusPlaces.js').then(({default:places})=>cityIndex(places))
    .catch(error=>{indexPromise=null;throw error;});
  return indexPromise;
}

export default function LoadTripMetrics({load,stops,previous}) {
  const [index,setIndex]=useState(null);
  const saved=dispatchMileage(load,stops);
  const needsIndex=!!stops?.length && (saved.loaded==null || (saved.empty==null && !!previous));
  useEffect(()=>{
    if (!needsIndex) return;
    let active=true;
    loadIndex().then(data=>{if(active)setIndex(data);}).catch(()=>{});
    return ()=>{active=false;};
  },[needsIndex]);
  const {loaded,empty,total,cityEstimate}=tripMileage(load,stops || [],previous,index);
  const denominator=total ?? loaded;
  const basis=total!==null ? 'all' : 'loaded';
  const grossRate=ratePerMile(load.gross_cents,denominator);
  const shareRate=ratePerMile(load.operator_share_cents,denominator);
  const miles=value=>value===null ? 'Pending' : value.toLocaleString('en-US')+' mi';
  return <section className={css.tripMetrics} aria-label="Trip estimate">
    <div><small>{total!==null ? 'Est. trip miles' : 'Est. loaded miles'}</small><strong>{miles(denominator)}</strong></div>
    <div><small>Gross / {basis} mi</small><strong>{grossRate || 'Pending'}</strong></div>
    <p>{miles(loaded)} loaded · {empty===null ? 'Empty miles pending' : miles(empty)+' empty'}</p>
    {shareRate && Number(load.operator_share_cents)!==Number(load.gross_cents) &&
      <p>Your share / {basis} mi <b>{shareRate}</b> before expenses</p>}
    {cityEstimate && <small className={css.tripBasis}>Approx. by city and stop order</small>}
  </section>;
}
