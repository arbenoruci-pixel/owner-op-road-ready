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
