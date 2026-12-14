import {isTestLoad} from './loadIdentity.js';

const fields='id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,pickup_at,pickup_timezone,delivery_at,delivery_timezone,actual_delivery_date,pod_received_at,final_pod_id,updated_at,gross_cents,load_type,billing_channel,broker_rules,cancelled_at';
const cancelled=load=>Boolean(load.cancelled_at)||load.status==='cancelled';
const completed=(load,trip)=>!cancelled(load)&&(trip?.completed??['delivered','closed'].includes(load.status));
const timestamp=value=>typeof value==='string'&&value.trim()?Date.parse(value):NaN;
function day(value,zone){
  try{
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:zone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value);
    const {year,month,day}=Object.fromEntries(parts.map(({type,value})=>[type,value]));
    return year+'-'+month+'-'+day;
  }
  catch{return new Date(value).toISOString().slice(0,10);}
}
function actualDay(value){
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
    Number.isFinite(timestamp(value))&&new Date(value).toISOString().slice(0,10)===value;
}

function dateAt(at,zone,label){
  if(typeof at!=='string'||!actualDay(at.slice(0,10)))return null;
  const time=timestamp(at);
  if(!Number.isFinite(time))return null;
  const dayOnly=at.length===10;
  return {at,zone:dayOnly?'UTC':zone||'UTC',dayOnly,label,day:dayOnly?at:day(time,zone),time};
}

// Rate confirmations can provide a local window without a timestamp.
// Read only a complete, valid calendar date at the start of the window.
function scheduleDay(schedule){
  const text=typeof schedule==='string'?schedule.trim():'';
  const us=/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?=\s|$)/.exec(text);
  const value=us?us[3]+'-'+us[1].padStart(2,'0')+'-'+us[2].padStart(2,'0'):
    /^(\d{4}-\d{2}-\d{2})(?=[ T]|$)/.exec(text)?.[1];
  return actualDay(value)?value:null;
}

function scheduled(stop,at,zone,label){
  return dateAt(stop?.at,stop?.zone||zone,label)||dateAt(at,zone,label)||
    dateAt(scheduleDay(stop?.schedule),'UTC',label);
}

// Use the same dates for display and ordering. A later office edit must
// never become the date of an active trip or a confirmed delivery.
export function companyLoadDates(load,trip,route={}){
  if(cancelled(load))return [dateAt(load.cancelled_at,'UTC','Cancelled')].filter(Boolean);
  const done=completed(load,trip);
  const pickupZone=route.pickup?.zone||load.pickup_timezone;
  const zone=route.delivery?.zone||load.delivery_timezone;
  if(done&&actualDay(load.actual_delivery_date)){
    const date=dateAt(load.actual_delivery_date,'UTC','Delivered');
    const receipt=timestamp(load.pod_received_at);
    if(Number.isFinite(receipt)&&day(receipt,zone)===date.day)date.time=receipt;
    return [date];
  }
  const pickup=dateAt(route.pickup?.doneAt,pickupZone,'Pickup')||
    scheduled(route.pickup,load.pickup_at,load.pickup_timezone,'Pickup');
  const delivery=scheduled(route.delivery,load.delivery_at,load.delivery_timezone,done?'Delivery appointment':'Delivery');
  if(!done)return [pickup,delivery].filter(Boolean);
  const fallback=dateAt(route.delivery?.doneAt,zone,'Delivered')||
    dateAt(load.pod_received_at,zone,'POD received')||delivery||pickup||dateAt(load.updated_at,'UTC','Updated');
  return fallback?[fallback]:[];
}

export function companyLoadDate(load,trip,route){
  return companyLoadDates(load,trip,route)[0]||null;
}

export function sortCompanyLoads(loads,tripStates={},routeEndpoints={}){
  const rank=load=>cancelled(load)?3:completed(load,tripStates[load.id])?2:tripStates[load.id]?.key==='active'?0:1;
  return loads.filter(load=>!isTestLoad(load)).map(load=>({load,rank:rank(load),date:companyLoadDate(load,tripStates[load.id],routeEndpoints[load.id])}))
    .sort((a,b)=>a.rank-b.rank||(b.date?.day||'').localeCompare(a.date?.day||'')||
      (b.date?.time??-Infinity)-(a.date?.time??-Infinity)||String(a.load.id).localeCompare(String(b.load.id)))
    .map(item=>item.load);
}

// Read every server page before applying the display pagination. Ordering a
// single pickup-date page would still hide a recent delivery with no pickup.
export async function readCompanyDriverLoads(client,operatorId){
  const result=[],seen=new Set(),size=200;
  for(let start=0;;start+=size){
    const {data,error}=await client.from('rr_lease_loads').select(fields)
      .eq('operator_id',operatorId).order('id').range(start,start+size-1);
    if(error)throw error;
    if(!Array.isArray(data))throw Error('The load list is unavailable.');
    for(const load of data){
      if(!load?.id||seen.has(load.id))throw Error('The load list changed. Refresh and try again.');
      seen.add(load.id);result.push(load);
    }
    if(data.length<size)return result;
  }
}
