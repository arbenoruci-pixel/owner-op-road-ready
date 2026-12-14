import {isTestLoad} from './loadIdentity.js';

const fields='id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,pickup_at,pickup_timezone,delivery_at,delivery_timezone,actual_delivery_date,pod_received_at,final_pod_id,updated_at,gross_cents,load_type,billing_channel,broker_rules,cancelled_at';
const cancelled=load=>Boolean(load.cancelled_at)||load.status==='cancelled';
const completed=(load,trip)=>!cancelled(load)&&(trip?.completed||['delivered','closed'].includes(load.status));
const timestamp=value=>typeof value==='string'&&value.trim()?Date.parse(value):NaN;
function day(value,zone){
  try{return new Intl.DateTimeFormat('en-CA',{timeZone:zone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);}
  catch{return new Date(value).toISOString().slice(0,10);}
}
function actualDay(value){
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
    Number.isFinite(timestamp(value))&&new Date(value).toISOString().slice(0,10)===value;
}

// Keep the confirmed delivery day independent of later invoice/payment edits.
// Legacy fallbacks keep their own labels so an appointment is never presented
// as a confirmed delivery date.
export function companyLoadDate(load,trip){
  const done=completed(load,trip),zone=load.delivery_timezone||'UTC';
  if(done&&actualDay(load.actual_delivery_date)){
    const receipt=timestamp(load.pod_received_at);
    return {at:load.actual_delivery_date,zone:'UTC',dayOnly:true,label:'Delivered',day:load.actual_delivery_date,
      time:Number.isFinite(receipt)&&day(receipt,zone)===load.actual_delivery_date?receipt:timestamp(load.actual_delivery_date)};
  }
  const candidates=done?[
    [load.pod_received_at,zone,'POD received'],[load.delivery_at,zone,'Delivery appointment'],
    [load.pickup_at,load.pickup_timezone,'Pickup'],[load.updated_at,'UTC','Updated'],
  ]:[
    [load.pickup_at,load.pickup_timezone,'Pickup'],[load.delivery_at,zone,'Delivery appointment'],[load.updated_at,'UTC','Updated'],
  ];
  for(const [at,timeZone,label] of candidates){
    const time=timestamp(at);
    if(Number.isFinite(time))return {at,zone:timeZone||'UTC',dayOnly:false,label,day:day(time,timeZone),time};
  }
  return null;
}

export function sortCompanyLoads(loads,tripStates={}){
  const rank=load=>cancelled(load)?2:completed(load,tripStates[load.id])?1:0;
  return loads.filter(load=>!isTestLoad(load)).map(load=>({load,rank:rank(load),date:companyLoadDate(load,tripStates[load.id])}))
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
