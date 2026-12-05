import {haversineMiles} from '../../source/src/core/gps/locationService.js';

const normalize = text => String(text ?? '').trim().toLowerCase().replace(/\./g,'').replace(/\bsaint\b/g,'st').replace(/\bfort\b/g,'ft').replace(/\s+/g,' ');

export function cityIndex(places) {
  const index = new Map();
  for (const [lat,lng,state,city] of places) {
    const key = normalize(city) + ',' + state;
    // Some states have multiple Census places with the same name.
    index.set(key,index.has(key) ? null : {lat,lng});
  }
  return index;
}

function cityPoint(address,index) {
  const match = String(address || '').match(/(?:^|[,\n])\s*([^,\n]+?),\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:,?\s+(?:USA?|United States))?\s*$/i);
  if (!match) return null;
  return index?.get(normalize(match[1])+','+match[2].toUpperCase()) || null;
}

function legMiles(from,to,index) {
  if (!from || !to) return null;
  // The very same street address can legitimately mean no repositioning.
  if (/^\s*\d+\s+\S+/.test(from) && normalize(from)===normalize(to)) return 0;
  const a=cityPoint(from,index), b=cityPoint(to,index);
  if (!a || !b || a===b) return null;
  // A planning approximation between city centers, applied to each leg separately.
  return haversineMiles(a,b)*1.2;
}

export function dispatchMileage(load,stops) {
  const saved=load.broker_rules?.tripMileage;
  if (!Array.isArray(saved?.stops) || !stops?.length || saved.stops.length!==stops.length ||
      !stops.every((s,i)=>(s.address || s.place || '')===saved.stops[i])) return {};
  return {
    loaded:Number.isSafeInteger(saved.loaded) && saved.loaded>0 ? saved.loaded : null,
    empty:Number.isSafeInteger(saved.empty) && saved.empty>=0 ? saved.empty : null,
  };
}

export function previousDeliveries(loads) {
  const previous=new Map();
  const ordered=loads.filter(l=>l.load_type==='FREIGHT' && !l.cancelled_at && l.status!=='cancelled' && Number.isFinite(Date.parse(l.pickup_at)))
    .sort((a,b)=>String(a.operator_id).localeCompare(String(b.operator_id)) || Date.parse(a.pickup_at)-Date.parse(b.pickup_at));
  let last=null, busyUntil=0;
  for (const load of ordered) {
    const pickup=Date.parse(load.pickup_at);
    if (last?.operator_id!==load.operator_id) {last=null;busyUntil=0;}
    const gap=pickup-Date.parse(last?.delivery_at);
    if (last?.delivery_address && gap>=0 && gap<=48*3600_000 && busyUntil<=Date.parse(last.pickup_at) &&
        pickup>Date.parse(last.pickup_at)) previous.set(load.id,last.delivery_address);
    if (last) busyUntil=Math.max(busyUntil,Date.parse(last.delivery_at) || 0);
    last=load;
  }
  return previous;
}

export function tripMileage(load,stops,previous,index) {
  const saved=dispatchMileage(load,stops);
  let loaded=saved.loaded ?? null;
  if (loaded===null && stops.length>=2 && stops[0].kind==='pickup' && stops.at(-1).kind==='delivery') {
    const legs=stops.slice(1).map((s,i)=>legMiles(stops[i].address,s.address,index));
    if (legs.every(mi=>mi!==null)) loaded=Math.round(legs.reduce((sum,mi)=>sum+mi,0)) || null;
  }
  const reposition=saved.empty ?? legMiles(previous,stops[0]?.address,index);
  const empty=reposition===null ? null : Math.round(reposition);
  const total=loaded!==null && empty!==null ? loaded+empty : null;
  return {loaded,empty,total,cityEstimate:(loaded!==null && saved.loaded==null) || (empty>0 && saved.empty==null)};
}

export function ratePerMile(cents,miles) {
  if (cents==null || !/^\d+(?:\.0+)?$/.test(String(cents)) || !Number.isSafeInteger(Number(cents)) || !(miles>0)) return null;
  return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(cents)/100/miles);
}
