'use client';
import {stopPresentation} from './stopPresentation.js';
import {stopGuideItems} from './stopGuide.js';
import css from './loadOverview.module.css';

export function Schedule({stop, fallback}) {
  // Preserve original windows and first-come instructions, including their local zones.
  const clockOnly=/^\d{1,2}:\d{2}\s*(?:AM|PM)?(?:\s+[A-Z]{2,4})?$/i.test(stop.schedule?.trim() || '');
  if((stop.schedule && !clockOnly) || !stop.at || !stop.zone || !Number.isFinite(Date.parse(stop.at)))return stop.schedule || fallback;
  try{
    const date=new Date(stop.at),zone=stop.zone;
    const localDay=value=>value.toLocaleDateString('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const days=(Date.parse(localDay(date))-Date.parse(localDay(new Date())))/86400000;
    const label=days===0?'Today':days===1?'Tomorrow':date.toLocaleDateString('en-US',{timeZone:zone,month:'short',day:'numeric'});
    const time=stop.schedule || date.toLocaleTimeString('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit',timeZoneName:'short'});
    return <><span>{label}</span> <b>{time}</b></>;
  }catch{return stop.schedule || fallback;}
}
export function LoadMemo({load,stop}){
  const steps=Array.isArray(load.steps)?load.steps:[];
  const reefer=typeof load.reefer_instructions==='string'?load.reefer_instructions.trim():'';
  const weight=steps.map(s=>[s?.title,s?.detail].filter(Boolean).join(' ')).join(' ').match(/\b(?:\d{1,3}(?:,\d{3})+|\d{3,6})\s*(?:lbs?\.?|pounds)\b/i)?.[0];
  const photo=stop.kind==='pickup'&&stopGuideItems(load,stop).find(item=>/reefer|temp(?:erature)?\b/i.test(item.label+' '+item.body) && /photo|picture|snapshot/i.test(item.body))?.body;
  const top=[reefer,weight&&!reefer.includes(weight)&&weight].filter(Boolean).join(' · ');
  if(!top&&!photo)return null;
  return <div className={css.memo}>
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d={reefer||photo?'M12 2v20M9 4l3 3 3-3M9 20l3-3 3 3M3.34 7l17.32 10M3.34 17l17.32-10M3 10l4-1-1-4m12 14-1-4 4-1M3 14l4 1-1 4M18 5l-1 4 4 1':'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10'}/></svg>
    <div>{top && <b>{top}</b>}{photo&&!reefer.includes(photo)&&<span>{photo}</span>}</div>
  </div>;
}

export function RemainingStops({stops,load,legs,focus,isFinished,onSelect,formatTime,locality}) {
  const future=stops.slice(stops.indexOf(focus)+1).filter(s=>!isFinished(s));
  if(!future.length)return null;
  const deliveries=future.every(s=>s.kind==='delivery');
  const title=deliveries?(future.length===1?'delivery':'deliveries'):(future.length===1?'stop':'stops');
  return <section className={css.plan} aria-label="Remaining stops">
    <div className={css.planHeading}><b>{future.length} {title}</b><span>Est. miles · Local times</span></div>
    {future.map(stop=>{
      const i=stops.indexOf(stop),prev=stops[i-1];
      const d=legs?.[i-1];
      const view=stopPresentation(load,stop,stops);
      const city=locality(view.address)||locality(view.rawAddress)||view.place||view.rawAddress||'Address pending';
      const from=prev?.kind==='pickup'?'pickup'+(prev.number>1?' '+prev.number:''):'stop '+(deliveries?prev.number:i);
      return <button type="button" key={stop.key||i} className={css.drop} onClick={()=>onSelect(stop)}>
        <span className={css.ordinal}>{deliveries?stop.number:i+1}</span>
        <span className={css.town}>{city}<span>{!deliveries && (stop.kind==='pickup'?'Pickup':'Delivery')+' · '}
          {d!=null?d.toLocaleString('en-US',{maximumFractionDigits:1})+' mi from '+from:'Miles pending'}</span>
        </span>
        <time><Schedule stop={stop} fallback={formatTime(stop.at,stop.zone)}/></time>
        <span aria-hidden="true">›</span>
      </button>;
    })}
  </section>;
}
