// Read-only presentation for Narta's own truck. Carrier revenue is 100%
// of verified invoice gross; owner-operator commission applies only to leased
// drivers in the separate, existing freightWeek settlement.
const safeCents=(x,label)=>{
  if(x==null||x==='')throw Error('Check '+label+' amount');
  const s=typeof x==='string'?x.trim():x;
  if((typeof s==='string'&&!/^-?\d+$/.test(s))||
     !Number.isSafeInteger(Number(s)))throw Error('Check '+label+' amount');
  return Number(s);
};
const inWeek=(date,week)=>{
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const next=new Date(week+'T12:00:00Z');
  next.setUTCDate(next.getUTCDate()+7);
  return date>=week&&date<next.toISOString().slice(0,10);
};
export function ownTruckOverview(data,activity=null,operatorId=null){
  if(!data||data.source!=='carrier_own_truck'||data.fee_bps!==0||
     typeof data.week_start!=='string'||!Array.isArray(data.verified_loads)||
     !Array.isArray(data.expenses)||!Array.isArray(data.pending_loads)||
     !Array.isArray(data.fuel_receipts)||
     operatorId&&data.operator_id!==operatorId)
    throw Error('Own-truck week does not match this carrier');
  const week=data.week_start;
  const gross=safeCents(data.gross_cents,'gross');
  const expense=safeCents(data.expense_cents,'expenses');
  const net=safeCents(data.margin_cents,'net');
  if(gross<0||gross-expense!==net)throw Error('Truck margin does not reconcile');
  const loads=new Set();
  let checkedGross=0;
  for(const l of data.verified_loads){
    if(!l?.id||loads.has(l.id)||!inWeek(l.service_date,week))throw Error('Verify load week');
    loads.add(l.id);
    const amount=safeCents(l.gross_cents,'load');
    if(amount<=0)throw Error('Review truck gross');
    checkedGross+=amount;
  }
  if(checkedGross!==gross)throw Error('Verified loads do not match revenue');
  const categories={fuel:0,insurance:0,eld:0,other:0,credit:0};
  const expenseIds=new Set(),charges=[];
  let checkedCosts=0,fuelCount=0;
  for(const e of data.expenses){
    if(!e?.id||expenseIds.has(e.id)||!inWeek(e.date,week))throw Error('Review expense source');
    expenseIds.add(e.id);
    const value=safeCents(e.amount_cents,'expense');
    checkedCosts+=value;
    if(value<0)categories.credit+=-value;
    else {
      const kind=['fuel','insurance','eld'].includes(e.kind)?e.kind:'other';
      categories[kind]+=value;
      if(kind==='fuel'&&value>0)fuelCount++;
    }
    charges.push({...e,amountCents:value});
  }
  if(checkedCosts!==expense)throw Error('Source expense records do not reconcile');
  const receiptIds=new Set(),unmatched=[];
  for(const r of data.fuel_receipts){
    if(!r?.id||receiptIds.has(r.id)||!inWeek(r.issued_on,week))
      throw Error('Review fuel receipt week');
    receiptIds.add(r.id);
    if(r.recorded!==true)unmatched.push(r);
  }
  if(activity?.has_recorded_amounts){
    if(safeCents(activity.gross_cents,'activity gross')!==gross||
       safeCents(activity.expense_cents,'activity costs')!==expense||
       safeCents(activity.margin_cents,'activity net')!==net)
       throw Error('Truck dashboard changed. Refresh PAY');
  }
  const rows=[
    {id:'gross',label:'Verified loads',note:loads.size+' loads in the week',cents:gross},
    {id:'fee',label:'Narta commission',note:'Own truck · no owner-op fee',cents:0},
    {id:'fuel',label:'Fuel',note:fuelCount+' recorded charges',cents:categories.fuel===0?0:-categories.fuel},
    {id:'insurance',label:'Insurance',note:categories.insurance?'Recorded cost':'No cost recorded yet',cents:-categories.insurance||0},
    {id:'eld',label:'ELD',note:categories.eld?'Actual provider bill':'Monthly · only when billed',cents:-categories.eld||0},
    ...(categories.other?[{id:'other',label:'Other expenses',note:'Repairs, tolls and recorded costs',cents:-categories.other}]:[]),
    ...(categories.credit?[{id:'credits',label:'Credits / refunds',note:'Recorded offsets',cents:categories.credit}]:[]),
  ];
  if(rows.reduce((sum,row)=>sum+row.cents,0)!==net)
    throw Error('Truck earnings overview does not match recorded margin');
  return {rows,netCents:net,grossCents:gross,expenseCents:expense,
    loadCount:loads.size,fuelCount,verifiedLoads:data.verified_loads,
    pendingLoads:data.pending_loads,expenses:charges,fuelReceipts:data.fuel_receipts,
    unmatchedReceipts:unmatched,week};
}
