import {CATEGORIES} from '../../lib/broker-requirements/core.js';
import {groupBrokerMemo,partitionBrokerMemo} from '../../lib/narta-ai/office-dashboard.js';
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
  const {action}=partitionBrokerMemo(brokerActions);
  for(const {items} of groupBrokerMemo(action)){
    const {evidence,guidance}=items[0];
    const link=active.get(evidence.loadId);
    if(!link||link.operatorId!==evidence.operatorId)continue;
    const id=link.loadId+':broker-email';
    const category=Object.hasOwn(CATEGORIES,evidence.category)?CATEGORIES[evidence.category]:'Check instructions';
    tasks.set(id,{...link,id,kind:'broker-email',tone:guidance.priority==='urgent'?'urgent':'warning',
      title:guidance.title||category,detail:'Broker email · '+items.length+(items.length===1?' item':' items')+' to verify',
      action:guidance.title==='Temperature conflict'?guidance.action:'Review the latest broker instructions'});
  }
  // Stable sort preserves the existing due-time order within each priority.
  return [...tasks.values()].sort((a,b)=>priority[a.tone]-priority[b.tone]);
}
