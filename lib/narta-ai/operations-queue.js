// Owner dashboard only. Do not use these display groups for automatic actions.
import {operationsCaseKey} from './operations-playbooks.js';

const list=value=>Array.isArray(value)?value:[];
const validId=v=>typeof v==='string' && v.trim().length>0;
const groupId=x=>JSON.stringify([x.operator_id,x.load_id]);

export function byLoad(items){
 const groups=new Map();
 for(const row of list(items)){
  if(!validId(row?.load_id)||!validId(row.operator_id))continue;
  const key=groupId(row);
  if(!groups.has(key))groups.set(key,{key,number:row.loadNumber,driver:row.driverName,items:[]});
  groups.get(key).items.push(row);
 }
 return [...groups.values()];
}

// An unlinked pickup scan on a paid, proven delivery is filing history.
// Never infer this from a load number, a partial route or payment alone.
function filedPickup(row,loads){
 if(row.rule_code!=='bol_unlinked'||!validId(row.stop_key))return false;
 const matches=loads.filter(l=>l?.id===row.load_id&&l.operatorId===row.operator_id);
 if(matches.length!==1)return false;
 const [load]=matches,bill=load.billing,stops=list(load.stops);
 if(!['delivered','closed'].includes(load.status)||load.routeTruncated!==false||
    !['paid_recorded','funded_verified'].includes(bill?.state)||bill.deliveryDisputed!==false||
    load.docs?.pending!==0||load.correction||load.returnOpen)return false;
 const drops=stops.filter(s=>s?.kind==='delivery');
 return drops.length>0&&drops.every(s=>s.podLinked===true)&&
   stops.every(s=>validId(s?.key)&&!s.pickupReopened&&(!s.terminalWorkflow||s.doneAt))&&
   new Set(stops.map(s=>s.key)).size===stops.length&&
   stops.some(s=>s.kind==='pickup'&&s.key===row.stop_key&&s.doneAt&&s.bolLinked===false);
}

export function operationsQueue(data){
 // A case can recur between scheduled scans. Show it once as current until
 // the next scan refreshes the timestamps. Keep distinct sources and stops.
 const cases=new Set(),current=[],prior=[],loads=list(data?.loads);
 for(const [rows,target] of [[list(data?.issues),current],[list(data?.priorCases),prior]]){
  for(const row of rows){
   if(!validId(row?.load_id)||!validId(row.operator_id)||!validId(row.rule_code))continue;
   const id=operationsCaseKey(row);
   if(cases.has(id))continue;
   cases.add(id);
   if(target===current&&filedPickup(row,loads))prior.push({...row,paidPaperwork:true});
   else target.push(row);
  }
 }
 return {current:byLoad(current),prior:byLoad(prior)};
}

export function caseAge(first,asOf){
 const elapsed=Date.parse(asOf)-Date.parse(first);
 if(!Number.isFinite(elapsed)||elapsed<0)return '';
 const minutes=Math.floor(elapsed/60000);
 if(minutes<60)return minutes+' min';
 if(minutes<1440)return Math.floor(minutes/60)+' h '+minutes%60+' min';
 return Math.floor(minutes/1440)+' d '+Math.floor(minutes%1440/60)+' h';
}

export function caseOwner(code){
 if(['stop_finish_pending','bol_unlinked','pod_unlinked','broker_task_unconfirmed'].includes(code))return 'Driver + dispatch';
 if(['temperature_conflict','appointment_review','detention_contact','clearance_pending','ratecon_missing'].includes(code))return 'Dispatch';
 if(code==='payment_deadline')return 'Settlements';
 if(['lumper_unapproved','invoice_not_submitted','factor_receipt_pending'].includes(code))return 'Billing';
 return 'Office';
}

export function stopHint(item,loads){
 if(!validId(item?.stop_key))return '';
 const stops=list(list(loads).find(l=>l?.id===item.load_id&&l?.operatorId===item.operator_id)?.stops);
 const i=stops.findIndex(x=>x?.key===item.stop_key);
 if(i<0||stops.some((x,j)=>i!==j&&x?.key===item.stop_key))return '';
 return 'Stop '+(i+1)+(stops[i].site?' · '+stops[i].site:'');
}

export function extraDisplay(item){
 const kind=({parking:'Parking / gate fee',detention:'Detention',tonu:'TONU',lumper:'Lumper / revised rate'})[item?.kind];
 const basic={kind:typeof kind==='string'?kind:'Expense',stage:'Review evidence',showAmount:false,
  action:'Verify the original document and written broker terms. No approval verified.'};
 switch(item?.kind+':'+item?.stage){
  case 'lumper:rate_approved':return {...basic,stage:'Rate approved',showAmount:true,action:'Confirm whether the amount is included or added before invoicing.'};
  case 'lumper:requested':return {...basic,stage:'Requested · awaiting approval',showAmount:true,action:'Verify the revised rate against the carrier receipt.'};
  case 'lumper:request_recorded':return {...basic,stage:'Request recorded · approval pending',showAmount:true,action:'Match the request to this receipt in sent mail before following up.'};
  case 'lumper:check_submission':return {...basic,stage:'Submission unconfirmed',showAmount:true,action:'Check sent mail before another request.'};
  case 'lumper:check_request':return {...basic,stage:'Request needs review',showAmount:true,action:'Check the current receipt and prior correspondence before requesting a revision.'};
  case 'tonu:tonu_confirmed':return {...basic,stage:'Cancellation amount verified',showAmount:true,action:'Check the confirmed amount against the statement.'};
  case 'tonu:check_cancellation':return {...basic,stage:'Cancellation to review',action:'Check dispatch and written TONU confirmation before recording any amount.'};
  case 'parking:ledger_credit':return {...basic,stage:'Linked credit posted',showAmount:true,action:'Reconcile the receipt with the posted credit and the broker response.'};
  case 'detention:ledger_posted':return {...basic,stage:'Office entry posted',showAmount:true,action:'Match the posted entry to the broker approval and invoice.'};
  case 'detention:contact_recorded':return {...basic,stage:'Contact recorded',action:'Check the broker response for a written amount and approval.'};
  case 'detention:check_contact':return {...basic,stage:'Notice to verify',action:'Compare check-in and release times with the rate terms and sent mail.'};
  default:return basic;
 }
}
