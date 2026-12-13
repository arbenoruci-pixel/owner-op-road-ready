import {moveDay} from './financials.js';
import {databaseCents} from '../../lib/rr-lease/intake-contract.js';
import {loadPayLines} from './payPresentation.js';

const revenue=new Set(['FREIGHT','FSC','DETENTION','LAYOVER','TONU']);
const asCents=(value,label)=>databaseCents(value,label);

// A read-only rendering adapter. For a locked statement, use only its posted
// entries and attached receipt originals; never read the open week's expenses.
export function driverSettlementSnapshot({operator,statement,totals,status,entries,routes,receipts,paidDate,expectedDate,costReviews=[]}){
  const locked=statement.status==='issued'||statement.status==='paid';
  if(locked&&!totals.isConfirmed)throw Error('Issued statement totals require reconciliation.');
  const accepted=entries.filter(row=>row.status==='POSTED'||(!locked&&row.status==='DRAFT'));
  const seen=new Set(),loadIds=new Set();
  for(const row of accepted){
    if(row.operator_id!==operator.id||row.settlement_id!==statement.settlement_id||!row.id||seen.has(row.id))
      throw Error('Statement entry identity mismatch.');
    seen.add(row.id);
  }
  const groups=loadPayLines(accepted).loads,lines=[];
  const add=(kind,date,label,detail,amountCents)=>lines.push({kind,date:date||null,label,detail,amountCents});
  const routeById=new Map(routes.map(row=>[row.id,row]));
  const receiptsById=new Map(receipts.map(row=>[row.id,row]));
  let gross=0,fees=0,deductions=0,credits=0;
  for(const group of groups){
    const load=routeById.get(group.id);
    if(!load?.load_number||loadIds.has(group.id))throw Error('Missing assigned load.');
    loadIds.add(group.id);
    const grossCents=asCents(String(group.gross),'load gross');
    const net=asCents(String(group.net),'load share');
    const fee=grossCents-net;
    if(grossCents<0||fee<0)throw Error('Invalid freight amounts.');
    gross+=grossCents;fees+=fee;
    const label='Load #'+load.load_number,date=load.actual_delivery_date||null;
    add('load',date,label,load.broker_name||group.description||'Freight',grossCents);
    const feeRates=[...new Set(accepted.filter(row=>row.load_id===group.id&&revenue.has(row.entry_type)).map(row=>row.fee_bps).filter(n=>n!=null))];
    if(fee)add('fee',date,feeRates.length===1?'Carrier fee · '+(Number(feeRates[0])/100)+'%':'Carrier fee',label,-fee);
  }
  for(const row of accepted){
    if(revenue.has(row.entry_type)){
      if(!loadIds.has(row.load_id))throw Error('Unmatched freight entry.');
      continue;
    }
    const effect=asCents(row.driver_effect_cents,'driver effect');
    const receipt=receiptsById.get(row.source_wallet_document_id);
    if(row.source_wallet_document_id&&!receipt)throw Error('Missing statement receipt.');
    const date=receipt?.issued_on||null;
    const detail=receipt?.title||row.description||row.entry_type.replaceAll('_',' ');
    if(effect>0){
      credits+=effect;add('credit',date,row.entry_type==='LUMPER_REIMBURSEMENT'?'Lumper reimbursement · 0% fee':'Credit',detail,effect);
    }else if(effect<0){
      deductions-=effect;
      const kind=row.entry_type==='FUEL'?'fuel':row.entry_type==='INSURANCE'?'insurance':'deduction';
      const carried=kind==='fuel'&&date&&date<statement.week_start;
      const label=kind==='fuel'?(carried?'Fuel · carried forward':'Fuel'):kind==='insurance'?'Insurance':row.entry_type==='ELD'?'ELD':'Deduction';
      add(kind,date,label,detail,effect);
    }
  }
  const net=gross-fees-deductions+credits;
  const target=totals.isConfirmed?totals.verifiedNetCents:totals.estimatedNetCents;
  if(!Number.isSafeInteger(net)||gross!==totals.feeEligibleGrossCents||fees!==asCents(statement.carrier_share_cents,'carrier fee')||
     deductions!==asCents(statement.carrier_deduction_cents,'deductions')||credits!==totals.totalCreditsCents||net!==target)
    throw Error('The statement lines do not reconcile to the saved totals.');
  const warnings=[];
  if(paidDate)warnings.push('Payment recorded on '+paidDate+'.');
  if(expectedDate)warnings.push('Expected payment '+expectedDate+'.');
  if(!locked)warnings.push('Draft only. Review all recorded charges before payment.');
  const eld=accepted.some(row=>row.entry_type==='ELD'&&asCents(row.driver_effect_cents,'ELD')<0);
  if(!eld&&costReviews.some(row=>row.kind==='eld'&&['none','complete'].includes(row.outcome)))warnings.push('No ELD deduction recorded.');
  return {weekStart:statement.week_start,weekEnd:moveDay(statement.week_start,6),
    statementDate:locked?null:moveDay(statement.week_start,7),
    driverName:operator.driver_name,payee:operator.company_name||operator.driver_name,
    reference:'W-'+statement.week_start.replaceAll('-','')+'-'+operator.id.slice(-8).toUpperCase(),
    status:status==='Issued'?'Issued · Not paid':status==='Paid'?'Paid':locked?'Payment details pending':'Draft',
    grossCents:gross,netCents:net,lines,warnings,blockers:[]};
}
