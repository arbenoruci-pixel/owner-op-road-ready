import {CATEGORIES} from '../../lib/broker-requirements/core.js';
import {brokerMemoBucket,groupBrokerMemo,partitionBrokerMemo,memoGuidance} from '../../lib/narta-ai/office-dashboard.js';
import {deliveryState} from './companyBilling.js';
import {isTestLoad} from './loadIdentity.js';

const priority={urgent:0,warning:1,info:2};
const actions={
  appointment:'Check arrival with the driver',
  'missing-bol':'Check pickup files and link the BOL',
  'missing-pod':'Check the stop and link the signed POD',
  'review-pod':'Match the POD to the delivery',
  'invoice-delivery':'Check the recipient and existing submission',
  invoice:'Check the amount and documents',
  settlement:'Open the week and check payment status',
};

// Match the existing factor_receipt_pending review window in ops_evaluate.
// Elapsed time invites a check only. It cannot establish failure or payment.
function needsReceiptReview(load,now){
  const b=load.billing;
  return load.billing_channel==='FIRSTLINE_FACTORED'&&b?.load_id===load.id&&
    b.source==='outlook'&&typeof b.invoice_number==='string'&&b.invoice_number.trim()&&!b.paid_at&&deliveryState(b)==='pending'&&
    /(Z|[+-]\d\d:?\d\d)$/i.test(b.invoiced_at)&&Date.parse(b.invoiced_at)<=now-2*60*60*1000;
}

// Project existing evidence only. BrokerWatch supplies its owner's memo rows,
// never the raw mailbox alert counts, which also include archived warnings.
export function companyDecisions(today,brokerActions=[],now=Date.now()){
  if(!today)return [];
  const tasks=new Map(),active=new Map();
  for(const issue of today.issues){
    if(tasks.has(issue.id))continue;
    tasks.set(issue.id,{...issue,action:issue.action||actions[issue.kind]});
  }
  for(const driver of today.drivers){
    for(const load of driver.loads){
      if(load.operator_id!==driver.operatorId||isTestLoad(load)||load.cancelled_at||
        !['assigned','picked_up','delivered','closed'].includes(load.status))continue;
      const link={operatorId:driver.operatorId,driverName:driver.name,loadId:load.id,loadNumber:load.load_number,target:'load'};
      if(['assigned','picked_up'].includes(load.status)&&!driver.tripStates[load.id]?.completed)active.set(load.id,link);
      if(needsReceiptReview(load,now)){
        const id=load.id+':firstline-receipt';
        tasks.set(id,{...link,id,kind:'firstline-receipt',tone:'warning',title:'Check FirstLine receipt',
          detail:load.billing.invoice_number+' · No receipt recorded after 2 hours',
          action:'Match the office reply to the original invoice'});
      }
    }
  }
  const {action}=partitionBrokerMemo(Array.isArray(brokerActions)?brokerActions.filter(row=>
    row&&active.get(row.loadId)?.operatorId===row.operatorId):[]);
  for(const {items} of groupBrokerMemo(action)){
    const {evidence,guidance}=items[0];
    const link=active.get(evidence.loadId);
    if(!link||link.operatorId!==evidence.operatorId)continue;
    const id=link.loadId+':broker-email';
    const category=Object.hasOwn(CATEGORIES,evidence.category)?CATEGORIES[evidence.category]:'Check instructions';
    tasks.set(id,{...link,id,kind:'broker-email',tone:guidance.priority==='urgent'?'urgent':'warning',
      title:guidance.title||category,detail:'Broker email'+(items.length>1?' · 1 of '+items.length+' items':''),
      // Retain only the selected identities. Never pass a mailbox quote into
      // the load detail, local storage, or a mutation payload.
      memoIds:items.map(i=>i.evidence.memoId),
      receivedAt:evidence.receivedAt,
      action:guidance.title==='Temperature conflict'?guidance.action:'Review the latest broker instructions'});
  }
  // Stable sort preserves the existing due-time order within each priority.
  return [...tasks.values()].sort((a,b)=>priority[a.tone]-priority[b.tone]);
}

// The inbox shows one headline per load. Resolving that headline must never
// resolve tracking, other setpoints or other requests in the same thread.
export function brokerSelection(item,byId){
  const notes=item.memoIds.map(id=>byId.get(id));
  if(notes.some(n=>!n||n.archived||n.operatorId!==item.operatorId||n.loadId!==item.loadId||!n.messageId))
    return {notes:[],current:[]};
  // The server already deduplicates identical quotes. Two different messages
  // can mention the very same temperatures while making different requests.
  return {notes,current:notes.slice(0,1)};
}

export function resolvedBrokerNotes(today,items){
  if(!today)return [];
  const active=new Map();
  for(const driver of today.drivers)for(const load of driver.loads){
    if(load.operator_id===driver.operatorId&&!load.cancelled_at&&!isTestLoad(load)&&
      ['assigned','picked_up'].includes(load.status)&&!driver.tripStates[load.id]?.completed)
      active.set(load.id,{driver,load});
  }
  return partitionBrokerMemo(items).archive.flatMap(n=>{
    const source=active.get(n.loadId);
    if(!n.archived||!n.messageId||!source||source.driver.operatorId!==n.operatorId||
       brokerMemoBucket({...n,archived:false})!=='action')return [];
    return [{id:n.memoId,loadNumber:source.load.load_number,driverName:source.driver.name,
      title:memoGuidance(n).title||CATEGORIES[n.category]||'Broker email',memo:n}];
  });
}
