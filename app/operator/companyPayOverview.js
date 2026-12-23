import {databaseCents,settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {chicagoDay,currentWeek,moveDay,paymentRecorded,recordedRevenue,weekStart} from './financials.js';
import {isTestLoad} from './loadIdentity.js';

const fields='settlement_id,operator_id,week_start,status,load_count,invoice_gross_cents,fee_eligible_gross_cents,lumper_reimbursement_cents,credit_cents,estimated_net_cents,verified_net_cents,net_cents,negative_balance_cents';
const rows=value=>Array.isArray(value)?value:[];
const validWeek=week=>/^\d{4}-\d{2}-\d{2}$/.test(week)&&Number.isFinite(Date.parse(week))&&weekStart(week)===week;

// Payments are ordered newest week first. At the read limit the oldest
// week may be split across drivers, but every later week is complete.
export function receiptsCoverWeek(receipts,week){
  if(!Array.isArray(receipts))return false;
  if(receipts.length<100)return true;
  const boundary=receipts.at(-1)?.week_start;
  return validWeek(boundary)&&week>boundary;
}

// This is gross on delivered loads, independent of settlement eligibility,
// reimbursements and the driver's share. Never total a partial load list.
export function deliveredGrossCents(driver,snapshot,now){
  if(!snapshot||snapshot.recentLimited||snapshot.recentUnavailable||snapshot.activeLimited||snapshot.activeUnavailable)return null;
  const today=chicagoDay(new Date(now)),monday=weekStart(today);
  const delivered=rows(driver.loads).filter(l=>l.operator_id===driver.operatorId&&l.load_type==='FREIGHT'&&
    !l.cancelled_at&&!isTestLoad(l)&&driver.tripStates?.[l.id]?.completed);
  if(delivered.some(({actual_delivery_date:date})=>!/^\d{4}-\d{2}-\d{2}$/.test(date)||
    !Number.isFinite(Date.parse(date))||moveDay(date,0)!==date||date>today))return null;
  const current=delivered.filter(l=>l.actual_delivery_date>=monday);
  const gross=current.length?recordedRevenue(current):null;
  return Number.isSafeInteger(gross)&&gross>=0?gross:null;
}

// The inbox already fetched payment evidence. Only ledger totals require a
// separate, bounded read; never download individual receipts or statements.
export async function readPayTotals(client,ids,statements,week,signal){
  if(!rows(statements).some(s=>ids.includes(s.operator_id)&&(s.status!=='draft'||s.week_start===week)))return [];
  const request=client.from('rr_lease_settlement_totals').select(fields).in('operator_id',ids)
    .order('week_start',{ascending:false}).order('operator_id').limit(100);
  const {data,error}=await (signal&&request.abortSignal?request.abortSignal(signal):request);
  if(error||!Array.isArray(data))throw Error('Could not verify statement totals.');
  return data;
}

function payment(row,week,now){
  const amountCents=databaseCents(row.payment_amount_cents,'payment_amount_cents');
  const time=Date.parse(row.paid_at);
  if(amountCents<=0||typeof row.paid_at!=='string'||!Number.isFinite(time)||time>now||chicagoDay(new Date(time))<week)
    throw Error('Check the recorded payment.');
  return {status:'paid',weekStart:week,amountCents,paidAt:row.paid_at};
}

// A later entry for an older week must not replace the most recent paid week.
export function newestPaidDriver(records){
  return records.filter(r=>r.latest?.status==='paid').sort((a,b)=>
    b.latest.weekStart.localeCompare(a.latest.weekStart)||
    Date.parse(b.latest.paidAt)-Date.parse(a.latest.paidAt))[0];
}

export function draftWithDeliveries(row,driver,snapshot,now){
  if(row?.status!=='draft'||row.weekStart!==currentWeek(new Date(now)))return row;
  const delivered=deliveredGrossCents(driver,snapshot,now);
  return delivered==null?row:{...row,deliveredCents:delivered};
}

function reconcile({weekStart:week,receipt,statement,ledger,conflict},now){
  if(conflict)throw Error('Multiple records for the same week.');
  const paid=receipt&&payment(receipt,week,now);
  // A confirmed freight payment freezes the reviewed week. Its working
  // accounting draft may still be open or show a different running total.
  if(paid&&(!statement||statement.status==='draft'))return paid;
  if(!statement)return {weekStart:week,status:'unknown'};
  const matches=ledger&&ledger.settlement_id===statement.id&&ledger.status===statement.status;
  const totals=matches?settlementDisplay(ledger):null;
  const grossCents=totals?.isConfirmed&&ledger.load_count>0?totals.feeEligibleGrossCents:null;
  if(statement.status==='paid'){
    const recorded=payment(statement,week,now);
    if(!totals?.isConfirmed||!paymentRecorded({...statement,payment_amount_cents:recorded.amountCents},totals.netCents,now)||
       (paid&&(paid.amountCents!==recorded.amountCents||Date.parse(paid.paidAt)!==Date.parse(recorded.paidAt))))
      throw Error('Check the payment against the ledger.');
    return {...recorded,grossCents};
  }
  if(paid||!['issued','draft'].includes(statement.status))throw Error('Check statement status.');
  if(statement.status==='issued'&&!totals?.isConfirmed)throw Error('Check the issued balance.');
  return {weekStart:week,status:statement.status,grossCents,amountCents:statement.status==='issued'?totals.netCents:null};
}

export function companyPayOverview(ids,{receipts,payStatements},totals,now){
  const current=currentWeek(new Date(now)),previous=moveDay(current,-7);
  const weeks=new Map(ids.map(id=>[id,new Map()]));
  const incomplete=![receipts,payStatements,totals].every(Array.isArray);
  const limited=[receipts,payStatements,totals].some(list=>rows(list).length>=100);
  let check=false;
  for(const [source,list] of [['statement',payStatements],['receipt',receipts],['ledger',totals]]){
    for(const row of rows(list)){
      const driver=weeks.get(row?.operator_id),week=row?.week_start;
      if(!driver)continue;
      if(!validWeek(week)){check=true;continue;}
      if(week>current)continue;
      const group=driver.get(week)||{weekStart:week};
      if(group[source])group.conflict=true;
      group[source]=row;
      driver.set(week,group);
    }
  }
  const byDriver=new Map();
  for(const [id,entries] of weeks){
    const records=new Map();
    for(const [week,group] of entries){
      try{
        const row=reconcile(group,now);
        // Missing receipts cannot establish that a ledger draft is still open.
        if(!receiptsCoverWeek(receipts,week)&&row.status!=='paid')
          records.set(week,{weekStart:week,status:'unknown'});
        else records.set(week,row);
      }catch{
        check=true;
        records.set(week,{weekStart:week,status:'check'});
      }
    }
    const at=week=>records.get(week)||{weekStart:week,status:'unknown'};
    const history=[...records.values()].filter(r=>['paid','check'].includes(r.status))
      .sort((a,b)=>b.weekStart.localeCompare(a.weekStart));
    const latest=history.find(r=>r.status==='paid')||null;
    byDriver.set(id,{current:at(current),previous:at(previous),grossCents:at(current).grossCents??null,
      history,latest});
  }
  return {byDriver,incomplete,limited,check};
}
