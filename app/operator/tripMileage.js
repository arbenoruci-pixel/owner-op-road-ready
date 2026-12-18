import {haversineMiles} from '../../source/src/core/gps/locationService.js';

const normalize = text => String(text ?? '').trim().toLowerCase().replace(/\./g,'').replace(/\bsaint\b/g,'st').replace(/\bfort\b/g,'ft').replace(/\s+/g,' ');

// ZIP keys are five-character strings. City keys always contain a comma.
export function cityIndex(places,zipRows='') {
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
  return index;
}

// Share one lazy lookup across driver cards and the office. No stop addresses
// leave the device. If a chunk is unavailable, use the other one and retry later.
let mileageIndex;
export function loadMileageIndex() {
  mileageIndex ??= Promise.allSettled([
    import('../../scripts/v110421/censusPlaces.js'),
    import('./usZipPoints.js'),
  ]).then(([cities,zips])=>{
    if (cities.status==='rejected' || zips.status==='rejected') mileageIndex=null;
    if (cities.status==='rejected' && zips.status==='rejected') return null;
    return cityIndex(cities.value?.default || [],zips.value?.default);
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
  const zip=postal && index.get(postal[1]);
  const city=(postal ? text.slice(0,postal.index) : text).trim().replace(/,$/,'').trim()
    .match(/(?:^|[,\n])\s*([^,\n]+?)(?:,\s*|\s+)([A-Z]{2})$/i);
  const name=city && normalize(city[1])+','+city[2].toUpperCase();
  const point=zip || (name && index.get(name));
  return point ? {point,name,hasZip:!!zip} : null;
}

function legMiles(from,to,index) {
  if (!from || !to) return null;
  // The very same street address can legitimately mean no repositioning.
  if (/^\s*\d+\s+\S+/.test(from) && normalize(from)===normalize(to)) return 0;
  const a=addressPoint(from,index), b=addressPoint(to,index);
  if (!a || !b || a.point===b.point) return null;
  // A city center and a ZIP center in that same city cannot measure a local leg.
  if (a.name && a.name===b.name && !(a.hasZip && b.hasZip)) return null;
  const miles=haversineMiles(a.point,b.point)*1.2;
  return Number.isFinite(miles) && miles>0 ? miles : null;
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

export function tripMileage(load,stops,previous,index) {
  const saved=dispatchMileage(load,stops);
  let loaded=saved.loaded ?? null;
  if (loaded===null && stops.length>=2 && stops[0].kind==='pickup' && stops.at(-1).kind==='delivery') {
    const legs=stops.slice(1).map((s,i)=>legMiles(stopAddress(stops[i]),stopAddress(s),index));
    if (legs.every(mi=>mi!==null)) loaded=Math.round(legs.reduce((sum,mi)=>sum+mi,0)) || null;
  }
  const reposition=saved.empty ?? legMiles(previous,stopAddress(stops[0]),index);
  const empty=reposition===null ? null : Math.round(reposition);
  const total=loaded!==null && empty!==null ? loaded+empty : null;
  return {loaded,empty,total,cityEstimate:(loaded!==null && saved.loaded==null) || (empty>0 && saved.empty==null)};
}

export function ratePerMile(cents,miles) {
  if (cents==null || !/^\d+(?:\.0+)?$/.test(String(cents)) || !Number.isSafeInteger(Number(cents)) || !(miles>0)) return null;
  return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(cents)/100/miles);
}
