import {chicagoDay,formatDay} from './financials.js';
import {freightWeek} from './freightWeek.js';

// A payment confirmation has a frozen office week, separate from any
// provisional driver ledger or draft PDF. Never substitute either for it.
export function paidFreightSnapshot(operatorId,receipt,week){
  const paidAt=Date.parse(receipt?.paid_at);
  if(!operatorId || receipt?.operator_id!==operatorId || week?.operator_id!==operatorId ||
     !receipt.week_start || week.week_start!==receipt.week_start || week.status!=='draft' ||
     !Number.isFinite(paidAt) || paidAt>Date.now() || Date.parse(week.paid_at)!==paidAt ||
     !Number.isSafeInteger(receipt.payment_amount_cents) || receipt.payment_amount_cents<=0 ||
     week.payment_amount_cents!==receipt.payment_amount_cents || !week.driver_name ||
     !Array.isArray(week.extras) || !Array.isArray(week.loads) || !week.loads.length)
    throw Error('Payment and statement do not match.');
  const day=chicagoDay(new Date(paidAt));
  // The server checks evidence references for duplicates without disclosing
  // them. Use display-only item numbers for the existing freight calculator.
  const extras=week.extras.map((item,i)=>({...item,reference:'Item '+(i+1)}));
  const snapshot=freightWeek(week,{extras});
  if(day<week.week_start || snapshot.blockers.length || snapshot.loadCount!==week.loads.length ||
     snapshot.netCents!==receipt.payment_amount_cents)
    throw Error('Statement does not reconcile to the payment.');
  return {...snapshot,statementDate:null,status:'Paid',
    warnings:['Payment recorded on '+formatDay(day)+'.']};
}
