import {haversineMiles} from '../../source/src/core/gps/locationService.js';
import {loadFreightNetwork} from './freightNetwork.js';

const normalize = text => String(text ?? '').trim().toLowerCase().replace(/\./g,'').replace(/\bsaint\b/g,'st').replace(/\bfort\b/g,'ft').replace(/\s+/g,' ');

// ZIP keys are five-character strings. City keys always contain a comma.
const networks=new WeakMap();
const gridKey=(lat,lng)=>lat*1000+lng;
export function cityIndex(places,zipRows='',network=null) {
  const index = new Map();
  for (const [lat,lng,state,city] of places) {
    const key = normalize(city) + ',' + state;
    // Some states have multiple Census places with the same name.
    index.set(key,index.has(key) ? null : {lat,lng});
  }
  if (zipRows) {
    for (const row of zipRows.split('\n')) {
      const [zip,lat,lng] = row.split(',');
      index.set(zip,{lat:Number(lat),lng:Number(lng)});
    }
  }
  if (network) networks.set(index,{network,nearest:new WeakMap(),cells:null});
  return index;
}

// Share one lazy lookup across driver cards and the office. No stop addresses
// leave the device. If a chunk is unavailable, use the other one and retry later.
let mileageIndex;
export function loadMileageIndex() {
  mileageIndex ??= Promise.allSettled([
    import('../../scripts/v110421/censusPlaces.js'),
    import('./usZipPoints.js'),
    loadFreightNetwork(),
  ]).then(([cities,zips,roads])=>{
    if (cities.status==='rejected' || zips.status==='rejected' ||
        (!roads.value && typeof window!=='undefined')) mileageIndex=null;
    if (cities.status==='rejected' && zips.status==='rejected' && !roads.value) return null;
    return cityIndex(cities.value?.default || [],zips.value?.default,roads.value);
  });
  return mileageIndex;
}

function addressPoint(address,index) {
  if (!address || !index) return null;
  const text=String(address).trim().replace(/[\s,]+(?:U\.?S\.?(?:A\.?)?|United States(?: of America)?)$/i,'').trim();
  // Prefer a ZIP at the end of the address. Reject bare house numbers
  // at the front and explicit trailing reference numbers.
  const postal=/(?:^|[\s,])(?:ref(?:erence)?|po|load|dock|door|order|unit)\s*#?\s*\d+$/i.test(text)
    ? null : text.match(/(?:^|[\s,])(\d{5})(?:-\d{4})?$/);
  const zip=postal && (index.has(postal[1]) || networks.get(index)?.network.has(postal[1])) ? postal[1] : null;
  const city=(postal ? text.slice(0,postal.index) : text).trim().replace(/,$/,'').trim()
    .match(/(?:^|[,\n])\s*([^,\n]+?)(?:,\s*|\s+)([A-Z]{2})$/i);
  const name=city && normalize(city[1])+','+city[2].toUpperCase();
  const point=zip ? index.get(zip) : (name && index.get(name));
  return point || zip ? {point,name,zip} : null;
}

// Only a known, unambiguous Census place can stand in for a missing ZIP.
// Require a nearby network access area. Never treat two different addresses
// in one ZIP as a measurement of local miles.
function routeZip(endpoint,index,roads) {
  const {zip,point}=endpoint;
  if (zip) return roads.network.has(zip)?zip:null;
  if (roads.nearest.has(point)) return roads.nearest.get(point);
  if (!roads.cells) {
    roads.cells=new Map();
    for (const [key,entry] of index) {
      if (!entry || key.length!==5 || !roads.network.has(key)) continue;
      const box=gridKey(Math.floor(entry.lat),Math.floor(entry.lng));
      if (!roads.cells.has(box)) roads.cells.set(box,[]);
      roads.cells.get(box).push(key);
    }
  }
  let best=8, nearest=null;
  for (let lat=Math.floor(point.lat-0.12);lat<=point.lat+0.12;lat++) {
    for (let lng=Math.floor(point.lng-0.25);lng<=point.lng+0.25;lng++) {
      for (const key of roads.cells.get(gridKey(lat,lng)) || []) {
        const distance=haversineMiles(index.get(key),point);
        if (distance<best) {best=distance;nearest=key;}
      }
    }
  }
  roads.nearest.set(point,nearest);
  return nearest;
}

const unknown={miles:null,source:'unknown'};
const tenths=value=>Math.round(value*10)/10;

export function estimateLegDetails(from,to,index) {
  if (!from || !to) return unknown;
  // The very same street address can legitimately mean no repositioning.
  if (/^\s*\d+\s+\S+/.test(from) && normalize(from)===normalize(to)) return {miles:0,source:'same'};
  const a=addressPoint(from,index), b=addressPoint(to,index);
  if (!a || !b || (a.point && a.point===b.point) || (a.zip && a.zip===b.zip)) return unknown;
  if (a.name && a.name===b.name && !(a.zip && b.zip)) return unknown;
  const roads=networks.get(index);
  if (roads) {
    const start=routeZip(a,index,roads), end=routeZip(b,index,roads);
    if (start && end) {
      const miles=roads.network.road(start,end);
      return miles==null ? unknown : {miles,source:'road'};
    }
  }
  // Older coarse estimate only for a missing road file or outside coverage.
  if (!a.point || !b.point) return unknown;
  const approximate=haversineMiles(a.point,b.point)*1.2;
  return Number.isFinite(approximate) && approximate>=0.5 ?
    {miles:Math.round(approximate),source:'coarse'} : unknown;
}

export function estimateLeg(from,to,index) {
  return estimateLegDetails(from,to,index).miles;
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

export function needsMileageIndex(load,stops,previous) {
  if (!stops?.length) return false;
  const saved=dispatchMileage(load,stops);
  return saved.loaded==null || (saved.empty==null && !!previous);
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

const stopAddress=stop=>stop?.address?.trim() || stop?.place?.trim();

export function tripMileageDetails(load,stops,previous,index) {
  const saved=dispatchMileage(load,stops);
  const sections=stops.slice(1).map((s,i)=>estimateLegDetails(stopAddress(stops[i]),stopAddress(s),index));
  const legs=sections.map(part=>part.miles);
  const sources=new Set();
  const manual=saved.loaded!=null || saved.empty!=null;
  if (manual) sources.add('dispatch');
  let loaded=saved.loaded ?? null;
  if (loaded===null && stops.length>=2 && stops[0].kind==='pickup' && stops.at(-1).kind==='delivery'
      && legs.every(mi=>mi!==null)) {
    loaded=tenths(legs.reduce((sum,mi)=>sum+mi,0)) || null;
    if (loaded!==null) {
      for (const part of sections) if (part.miles>0) sources.add(part.source);
    }
  }
  let empty=saved.empty ?? null;
  if (empty===null) {
    const reposition=estimateLegDetails(previous,stopAddress(stops[0]),index);
    empty=reposition.miles;
    if (empty>0) sources.add(reposition.source);
  }
  const cityEstimate=sources.has('road') || sources.has('coarse');
  const source=sources.size>1 ? 'mixed' : sources.values().next().value || 'unknown';
  const total=loaded!==null && empty!==null ? tenths(loaded+empty) : null;
  return {loaded,empty,total,cityEstimate,legs,source};
}

export function tripMileage(load,stops,previous,index) {
  const {loaded,empty,total,cityEstimate}=tripMileageDetails(load,stops,previous,index);
  return {loaded,empty,total,cityEstimate};
}

export function ratePerMile(cents,miles) {
  if (cents==null || !/^\d+(?:\.0+)?$/.test(String(cents)) || !Number.isSafeInteger(Number(cents)) || !(miles>0)) return null;
  return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(cents)/100/miles);
}
