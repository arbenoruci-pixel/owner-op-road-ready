import {chicagoDay,moveDay,weekStart as monday} from './financials.js';
import {databaseCents} from '../../lib/rr-lease/intake-contract.js';

// Freight only. Calendar accounting, historical weeks, and Relay retain their rules.
export function currentFreightWeek(now=new Date()){
  const day=chicagoDay(now),week=monday(day);
  if(day<'2026-12-21'||day!==week)return week;
  const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'2-digit',hourCycle:'h23'}).format(now));
  return hour<12?moveDay(week,-7):week;
}

const earnings=new Set(['FREIGHT','FSC','DETENTION','LAYOVER','TONU']);
const charges=new Set(['FUEL','INSURANCE','ELD','OTHER','ADVANCE']);
const extras=new Set(['eld','other','advance','credit','drug_test']);
const references=value=>String(value??'').trim().toLowerCase().replace(/\s+/g,' ');
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
// A personal purchase is saved at its actual value, with no effect on pay.
// The same wording is used in the details, original receipt and draft PDF.
export function driverFuelNote(cents,description=''){
  const value=usd.format(cents/100);
  return [description,description.includes(value)?'':value,'$0 deducted'].filter(Boolean).join(' · ');
}
const validDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&moveDay(value,0)===value;
function amount(value){
  try{
    const cents=databaseCents(value,'weekly settlement');
    if(Math.abs(cents)<=100000000000)return cents;
  }catch{}
  return null;
}
export function driverFuelAmount(entry){
  if(entry?.entry_type!=='FUEL'||entry.paid_by!=='operator'||!['DRAFT','POSTED'].includes(entry.status))return null;
  const cents=amount(entry.amount_cents);
  return cents>0&&amount(entry.driver_effect_cents)===0?cents:null;
}
function driverShare(cents,bps){
  // Match the existing ledger. It rounds the driver's share on each item.
  return Number((BigInt(cents)*BigInt(bps)+5000n)/10000n);
}

// Build an office estimate. This never changes, issues or pays an existing statement.
export function freightWeek(raw,edits={}){
  const weekStart=raw.week_start;
  if(!validDay(weekStart)||monday(weekStart)!==weekStart||!raw.operator_id)throw Error('Choose a driver and a Monday.');
  const weekEnd=moveDay(weekStart,6),statementDate=moveDay(weekStart,7);
  const thisWeek=d=>validDay(d)&&d>=weekStart&&d<statementDate;
  const warnings=new Set(raw.warnings||[]),blocks=new Set(raw.blockers||[]);
  const lines=[],included=new Set(),names=new Set(),referencesUsed=new Set();
  const sources=key=>{
    const rows=raw[key];
    if(!Array.isArray(rows)){blocks.add('Refresh to check missing '+key+'.');return [];}
    return rows.filter(r=>{
      if(!r||r.operator_id&&r.operator_id!==raw.operator_id){blocks.add('Check the driver on each record.');return false;}
      return true;
    });
  };
  const add=(kind,date,label,detail,amountCents)=>lines.push({kind,date,label,detail,amountCents:amountCents||0});
  const reviews=new Map((raw.reviews||[]).map(r=>[r.kind,r.outcome]));
  const receipts=new Map(),seenFiles=new Set(),usedReceipts=new Set();
  const ledger=[],revenue=new Map(),ids=new Set(),held=new Set();
  let grossCents=0,feeCents=0,fuelCents=0,driverFuelCents=0,fuelRefundCents=0,fuelCount=0,creditsCents=0,extrasCents=0;
  let drafts=0,driverFuelCount=0;
  if(raw.eligible===false)blocks.add('Open the original statement for this driver.');
  if(raw.status!=='draft')blocks.add('Use the existing statement for this closed week.');
  if(raw.saved_hash&&raw.source_hash!==raw.saved_hash)warnings.add('Sources changed since the last save. Review this estimate.');
  for(const r of sources('receipts')){
    if(r.is_current===false)continue;
    if(!validDay(r.issued_on)){blocks.add('Check the date on each fuel receipt.');continue;}
    if(Object.hasOwn(r,'cutoff_week')&&(r.cutoff_week!==weekStart||r.issued_on<weekStart||r.issued_on>statementDate)){
      blocks.add('Verify the Monday charge time for '+(r.title||r.issued_on)+' in fuel review. Book it once to the correct week after checking the payer.');
      continue;
    }
    // A documented one-week carry keeps the actual purchase date on all statements.
    if(r.deferred_to!=null){
      if(r.deferred_to!==weekStart||monday(r.issued_on)!==moveDay(weekStart,-7)){
        blocks.add('Check the authorized week for this fuel receipt.');continue;
      }
    }else if(!thisWeek(r.issued_on)&&r.cutoff_week!==weekStart)continue;
    if(!r.id||!r.is_ready){blocks.add('Review the incomplete fuel receipt.');continue;}
    if(receipts.has(r.id)||r.sha256&&seenFiles.has(r.sha256)){blocks.add('Check duplicate fuel receipts.');continue;}
    receipts.set(r.id,r);
    if(r.sha256)seenFiles.add(r.sha256);
  }
  for(const e of sources('ledger')){
    if(e.status==='VOID')continue;
    const type=e.entry_type,ref=references(e.source_reference);
    if(!e.id||ids.has(e.id)||!raw.settlement_id||e.settlement_id!==raw.settlement_id){
      blocks.add('Check duplicate or misallocated settlement entries.');continue;
    }
    ids.add(e.id);
    if(ref)referencesUsed.add(ref);
    if(!['POSTED','DRAFT'].includes(e.status)){
      held.add(type);blocks.add('Review held settlement entries.');continue;
    }
    const value=amount(e.amount_cents),effect=amount(e.driver_effect_cents);
    if(value===null||effect===null){blocks.add('Check the amount on each ledger entry.');continue;}
    if(e.status==='DRAFT'&&!driverFuelAmount(e))drafts++;
    if(earnings.has(type)||type==='LUMPER_REIMBURSEMENT'){
      if(!e.load_id){blocks.add('Match all earnings to a load.');continue;}
      const list=revenue.get(e.load_id)||[];
      list.push({...e,value,effect});
      revenue.set(e.load_id,list);
    }else ledger.push({...e,value,effect,ref});
  }
  if(drafts)warnings.add(drafts+' draft '+(drafts===1?'entry needs':'entries need')+' verification.');
  const loads=sources('loads').sort((a,b)=>String(a.delivery_date).localeCompare(String(b.delivery_date)));
  for(const l of loads){
    const number=String(l.load_number||'').trim(),title='Load #'+number;
    if(l.cancelled_at||['staging','cancelled'].includes(l.status)||l.billing_channel!=='FIRSTLINE_FACTORED')continue;
    const actual=l.actual_delivery_date;
    const instant=typeof l.completed_at==='string'&&/(Z|[+-]\d\d:\d\d)$/i.test(l.completed_at)&&
      Number.isFinite(Date.parse(l.completed_at))?chicagoDay(new Date(l.completed_at)):null;
    const date=actual||instant;
    const complete=l.all_stops_done||['delivered','closed'].includes(l.status)&&actual;
    if(!complete||!date){
      if(complete||l.delivery_date||l.billing_status==='invoiced'||l.billing_status==='paid')blocks.add('Verify delivery for '+title+'.');
      continue;
    }
    if(!validDay(date)||l.delivery_date&&l.delivery_date!==date){
      blocks.add('Check the delivery date for '+title+'.');continue;
    }
    if(Object.hasOwn(l,'cutoff_week')&&(l.cutoff_week!==weekStart||date<weekStart||date>statementDate)){
      blocks.add('Check the signed POD for '+title+' and confirm the actual Monday unload time in Chicago.');
      continue;
    }
    if(!thisWeek(date)&&l.cutoff_week!==weekStart)continue;
    if(l.date_source==='pod'&&(!l.pod_complete||!['invoiced','paid'].includes(l.billing_status))){
      blocks.add('Verify the final POD date for '+title+'.');continue;
    }
    if(l.prior_week&&l.prior_week!==weekStart||l.settlement_id&&l.settlement_id!==raw.settlement_id){
      blocks.add(title+' is assigned to another week.');continue;
    }
    if(!l.id||!number||included.has(l.id)||names.has(number.toLowerCase())){
      blocks.add('Check missing or duplicate load numbers.');continue;
    }
    if(!actual&&l.date_source==='pod')warnings.add(title+' uses the final POD upload date. Confirm delivery on '+date+'.');
    if(!l.pod_complete&&l.load_type!=='TONU')warnings.add('Review delivery paperwork for '+title+'.');
    const gross=amount(l.gross_cents),share=amount(l.share_bps);
    if(gross===null||gross<=0||share===null||share<7000||share>10000){
      blocks.add('Check rate and driver share for '+title+'.');continue;
    }
    // An allocated load replaces the estimate. Do not use both, or charge
    // commission on a reimbursement included in an itemized invoice.
    const items=revenue.get(l.id)||[];
    let chargeable=gross,fee=gross-driverShare(gross,share),reimbursed=0;
    if(items.length){
      chargeable=0;fee=0;
      const types=new Set();
      let mismatch=false;
      for(const e of items){
        if(e.value<0||types.has(e.entry_type))mismatch=true;
        types.add(e.entry_type);
        if(e.entry_type==='LUMPER_REIMBURSEMENT'){
          if(e.effect!==e.value)mismatch=true;
          reimbursed+=e.value;
        }else{
          if(amount(e.fee_bps)!==10000-share||e.effect!==driverShare(e.value,share))mismatch=true;
          chargeable+=e.value;fee+=e.value-e.effect;
        }
      }
      if(!chargeable||chargeable+reimbursed!==gross||mismatch){blocks.add('Reconcile the ledger for '+title+'.');continue;}
    }else if(l.settlement_id||held.has('FREIGHT')){
      blocks.add('Check missing earnings for '+title+'.');continue;
    }else if(l.ledger_mode==='ITEMIZED'){
      if(!l.pod_complete||!['invoiced','paid'].includes(l.billing_status)){
        blocks.add('Confirm the itemized charges for '+title+'.');continue;
      }
      warnings.add(title+' uses the billed total. Verify any fee-free reimbursements before issuing.');
    }
    included.add(l.id);names.add(number.toLowerCase());
    grossCents+=chargeable;feeCents+=fee;
    add('load',date,title,l.broker_name||'Freight',chargeable);
    if(fee)add('fee',date,'Carrier fee · '+((10000-share)/100)+'%',title,-fee);
    if(reimbursed){creditsCents+=reimbursed;add('credit',date,'Lumper reimbursement',title,reimbursed);}
  }
  if([...revenue.keys()].some(id=>!included.has(id)))blocks.add('Review earnings outside the confirmed delivery list.');

  const recurring=new Map(),fuelRefs=new Set(),purchases=new Set();
  // A contradicting carrier entry must not reduce the displayed check while
  // the office reconciles a duplicate, regardless of ledger order.
  const personal=ledger.filter(e=>e.entry_type==='FUEL'&&e.paid_by==='operator');
  const personalIds=new Set(personal.map(e=>e.source_wallet_document_id).filter(Boolean));
  const personalRefs=new Set(personal.map(e=>e.ref).filter(Boolean));
  for(const e of ledger){
    const type=e.entry_type,id=e.source_wallet_document_id,receipt=receipts.get(id);
    const operator=e.paid_by==='operator';
    if(charges.has(type)&&!['carrier','operator'].includes(e.paid_by)||
      type==='FUEL'&&operator&&e.value<=0||
      e.effect!==(operator&&charges.has(type)?0:e.value)){
      blocks.add('Verify the payer and amount on each adjustment.');continue;
    }
    const day=e.purchased_on||receipt?.issued_on||weekStart;
    const detail=e.description||e.source_reference||'Ledger adjustment';
    if(type==='FUEL'||(type==='CREDIT'||type==='REVERSAL')&&(receipt||e.ref.startsWith('mudflap:'))){
      const refund=e.effect>0;
      const carried=receipt?.deferred_to===weekStart;
      if((!thisWeek(day)&&!carried&&receipt?.cutoff_week!==weekStart)||receipt&&receipt.issued_on!==day){
        blocks.add('Check the purchase week of each fuel receipt.');continue;
      }
      if(!refund){
        if(purchases.has(id)||e.ref&&fuelRefs.has(e.ref)||
           !operator&&(personalIds.has(id)||personalRefs.has(e.ref))){
          blocks.add('Review duplicate fuel charges.');continue;
        }
        if(!receipt){blocks.add('Match every fuel charge to a receipt.');continue;}
        purchases.add(id);
        if(e.ref)fuelRefs.add(e.ref);
        fuelCount++;
      }
      if(receipt)usedReceipts.add(id);
      if(operator&&type==='FUEL'){
        driverFuelCount++;
        driverFuelCents+=e.value;
        add('fuel',day,'Fuel · driver paid',driverFuelNote(e.value,detail),0);
      }else if(refund){
        fuelRefundCents+=e.effect;creditsCents+=e.effect;
        add('credit',day,'Fuel refund',detail,e.effect);
      }else{
        fuelCents-=e.effect;
        add('fuel',day,carried?'Fuel · carried forward':'Fuel',detail,e.effect);
      }
      continue;
    }
    if((type==='INSURANCE'||type==='ELD')&&e.effect<=0&&!e.reversal_of_id){
      if(recurring.has(type))blocks.add('Review duplicate '+type.toLowerCase()+' charges.');
      else recurring.set(type,e);
      continue;
    }
    if(e.effect>0){
      creditsCents+=e.effect;add('credit',day,'Credit',detail,e.effect);
    }else if(e.effect<0){
      extrasCents-=e.effect;add('deduction',day,'Deduction',detail,e.effect);
    }
  }
  if(receipts.size>usedReceipts.size)blocks.add('Match all fuel receipts to this week’s charges.');
  if(reviews.get('fuel')==='deferred'||reviews.get('fuel')==='none'&&fuelCount>driverFuelCount)blocks.add('Review deferred or conflicting fuel charges.');
  if(!fuelCount&&!reviews.has('fuel'))warnings.add('Confirm that there were no fuel purchases this week.');
  const schedules=sources('schedules');
  function weekly(kind,label,edit){
    const matching=schedules.filter(s=>s.kind===kind&&(!s.first_week||s.first_week<=weekStart)&&(!s.last_week||s.last_week>=weekStart));
    const schedule=matching[0],existing=recurring.get(kind.toUpperCase());
    const scheduled=schedule?.paid_by==='operator'?0:schedule?.weekly_cents??0;
    const contract=schedule?.source==='contract';
    if(contract&&edit!=null&&amount(edit)!==amount(scheduled))blocks.add('Use the authorized '+label+' rate.');
    const value=amount(contract?scheduled:edit??scheduled);
    if(matching.length>1||value===null||value<0||edit!=null&&value>100000000||schedule&&!['operator','carrier'].includes(schedule.paid_by)){
      blocks.add('Check weekly '+label+'.');return 0;
    }
    if(existing){
      if((schedule||edit!=null)&&-existing.effect!==value)blocks.add('Reconcile weekly '+label+' with the recorded charge.');
      if(existing.effect)add(kind==='eld'?'deduction':kind,weekStart,label,'Already recorded',existing.effect);
      return -existing.effect||0;
    }
    if(held.has(kind.toUpperCase())||reviews.get(kind)==='deferred'||reviews.get(kind)==='none'&&value){
      blocks.add('Review deferred or conflicting '+label+'.');return 0;
    }
    if(value)add(kind==='eld'?'deduction':kind,weekStart,label,'Weekly',-value);
    return value;
  }
  const insuranceCents=weekly('insurance','Insurance',edits.insuranceCents);
  const eldCents=weekly('eld','ELD',edits.eldCents);
  const changes=edits.extras??sources('extras');
  if(changes.length>100)blocks.add('Limit each week to 100 one-time items.');
  for(const extra of changes){
    const ref=references(extra.reference),cost=amount(extra.amount_cents);
    if(ref.length<3||ref.length>160||/^(mudflap:|weekly\/)/.test(ref)||!extras.has(extra.kind)||
      !extra.description?.trim()||extra.description.trim().length>240||cost===null||cost<=0){
      blocks.add('Complete each one-time item and its reference.');continue;
    }
    if(referencesUsed.has(ref)){blocks.add('Review the repeated reference '+extra.reference+'.');continue;}
    referencesUsed.add(ref);
    const credit=extra.kind==='credit';
    if(credit)creditsCents+=cost;
    else extrasCents+=cost;
    add(credit?'credit':'deduction',weekEnd,extra.description,'One time · '+extra.reference,credit?cost:-cost);
  }
  const netCents=grossCents-feeCents-fuelCents-insuranceCents-eldCents-extrasCents+creditsCents;
  if(!Number.isSafeInteger(netCents)||netCents!==lines.reduce((n,line)=>n+line.amountCents,0))throw Error('Check weekly totals.');
  if(netCents<0)warnings.add('Negative balance. No check is due.');
  return {weekStart,weekEnd,statementDate,driverName:raw.driver_name,payee:raw.company_name||raw.driver_name,
    status:'Draft',reference:'W-'+weekStart.replaceAll('-','')+'-'+raw.operator_id.slice(-8).toUpperCase(),
    lines,grossCents,feeCents,fuelCents,driverFuelCount,driverFuelCents,fuelRefundCents,creditsCents,insuranceCents,eldCents,
    netCents,extrasCents,loadCount:included.size,fuelCount,warnings:[...warnings],blockers:[...blocks]};
}
