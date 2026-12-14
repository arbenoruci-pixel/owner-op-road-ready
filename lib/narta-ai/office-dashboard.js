// Presentation-only memo. Original evidence and operational permissions remain unchanged.
import {brokerNextAction} from './company-policy.js';
const ranks={urgent:0,before_pickup:1,before_departure:1,timely:2,at_delivery:2,review:3};
const labels={urgent:'Time-sensitive review',before_pickup:'Before pickup',before_departure:'Before departure',timely:'Review promptly',at_delivery:'At delivery',review:'Needs review'};
export const priorityLabel=p=>Object.hasOwn(labels,p)?labels[p]:labels.review;
const rank=p=>Object.hasOwn(ranks,p)?ranks[p]:ranks.review;
export function memoGuidance(evidence){
  const quote=String(evidence?.quote??'');
  // Only flag a direct, explicit Fahrenheit conflict between the RC and BOL.
  // Never select a setpoint or infer a missing unit/number.
  const rc=quote.match(/\b(?:rc|rate\s+con(?:firmation)?)\b[^0-9\r\n-]{0,24}?(-?\d{1,3})\s*°?\s*f\b/i);
  const bol=quote.match(/\bbol\b[^0-9\r\n-]{0,24}?(-?\d{1,3})\s*°?\s*f\b/i);
  if(rc&&bol&&Number(rc[1])!==Number(bol[1]))return {title:'Temperature conflict',actor:'dispatch',priority:'urgent',action:'RC: '+Number(rc[1])+'°F · BOL: '+Number(bol[1])+'°F. Obtain written confirmation from the broker before choosing a setpoint.'};
  return brokerNextAction(evidence?.category,quote);
}
// Display nonzero sub-cent metered estimates without implying zero usage.
// Budget limits and reservations are still enforced server-side.
export function formatAiUsageMicros(value){
  if(value===null||value===undefined||value==='')return 'Unavailable';
  const micros=Number(value);
  if(!Number.isSafeInteger(micros)||micros<0)return 'Unavailable';
  if(micros===0)return '$0.00';
  return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:micros<10000?6:2}).format(micros/1000000);
}
const time=e=>Date.parse(e?.receivedAt)||0;
export function groupBrokerMemo(evidence){
  const groups=new Map();
  (Array.isArray(evidence)?evidence:[]).forEach((item,i)=>{
    if(!item||typeof item!=='object')return;
    const id=item.loadId&&item.operatorId?JSON.stringify([item.operatorId,item.loadId]):'unmatched-'+i;
    if(!groups.has(id))groups.set(id,{id,items:[]});
    groups.get(id).items.push({evidence:item,guidance:memoGuidance(item)});
  });
  const order=(a,b)=>rank(a.guidance.priority)-rank(b.guidance.priority)||time(b.evidence)-time(a.evidence);
  const result=[...groups.values()];
  for(const g of result)g.items.sort(order);
  return result.sort((a,b)=>order(a.items[0],b.items[0]));
}


// This is presentation triage only. Every non-archived source remains
// available in Action or Review; completed shipments move to History.
// An archived source never proves that a required stop or invoice is complete.
export function brokerMemoBucket(item){
  if(item?.archived===true||['delivered','closed','cancelled'].includes(item?.loadStatus))return 'archive';
  const text=String(item?.quote??'').trim();
  const g=memoGuidance(item);
  if(g.title==='Temperature conflict')return 'action';
  // Acknowledgements and outgoing document copies are evidence, not new commands.
  const own=/^(?:docs@nartaexpress\.com|nartaexpress@hotmail\.com)$/i.test(String(item?.sender??'').trim());
  const trackingAck=item?.category==='tracking'&&/\b(?:tracking (?:is )?active|load track (?:has been )?started|can see (?:the )?(?:driver|location))\b/i.test(text)&&!/\b(?:not|missing|inactive|unable|cannot|can.t|action required)\b/i.test(text)&&!/\?/.test(text);
  const sentCopy=/^(?:hi\b.{0,90}[,!]?\s*)?(?:please find attached|attached (?:is|are))\b/i.test(text);
  // A complete, affirmative reference confirmation or factual reefer reading
  // is source evidence rather than a new driver command. Keep it in Review;
  // conditional, conflicting, missing, or requested values remain actionable.
  const referenceAck=item?.category==='pickup_ref'&&/^(?:the\s+)?(?:pick[ -]?up|pu)\s+(?:number|reference|ref\.?|#)\s*#?\s*[a-z0-9][a-z0-9-]{0,39}(?:\s+for\s+load\s+#?\s*[a-z0-9][a-z0-9-]{0,39})?\s+(?:is|has been)\s+confirmed[.!]?$/i.test(text);
  const reeferReading=item?.category==='temperature'&&/^(?:the\s+)?setpoint\s+is\s+-?\d{1,3}(?:\.\d+)?\s*°?\s*f,\s*(?:the\s+)?displayed\s+box\s+temperature\s+is\s+-?\d{1,3}(?:\.\d+)?\s*°?\s*f,\s*(?:and\s+)?(?:the\s+)?unit\s+is\s+in\s+continuous\s+mode[.!]?$/i.test(text);
  if(own||trackingAck||sentCopy||referenceAck||reeferReading||!item?.category||item.category==='other'||!['assigned','picked_up'].includes(item?.loadStatus))return 'review';
  return 'action';
}
export function partitionBrokerMemo(items){
  const buckets={action:[],review:[],archive:[]},seen=new Set();
  for(const item of Array.isArray(items)?items:[]){
    if(!item||typeof item.memoId!=='string'||!item.memoId||seen.has(item.memoId))continue;
    seen.add(item.memoId);
    buckets[brokerMemoBucket(item)].push(item);
  }
  return buckets;
}
export function memoArchiveSelection(items){
  return items.map(item=>({memoId:item.memoId,loadId:item.loadId,messageId:item.messageId}));
}
