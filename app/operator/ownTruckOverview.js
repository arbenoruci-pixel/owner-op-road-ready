// Read-only own-truck margin. Document verification and an office-marked
// payment are distinct sources. Neither line is a new payment or settlement.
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
  const loads=new Set(),loadNumbers=new Set(),invoices=new Set();
  const officeLoads=data.office_loads===undefined?[]:data.office_loads;
  if(!Array.isArray(officeLoads))throw Error('Review office invoices');
  const reference=s=>typeof s==='string'?s.trim().toUpperCase():'';
  let checkedGross=0;
  for(const l of data.verified_loads){
    if(!l?.id||loads.has(l.id)||!inWeek(l.service_date,week))throw Error('Verify load week');
    loads.add(l.id);
    loadNumbers.add(reference(l.load_number));
    const amount=safeCents(l.gross_cents,'load');
    if(amount<=0)throw Error('Review truck gross');
    checkedGross+=amount;
  }
  let officeGross=0;
  for(const l of officeLoads){
    const number=reference(l?.load_number),invoice=reference(l?.invoice_number);
    if(!l?.id||loads.has(l.id)||!number||loadNumbers.has(number)||!invoice||invoices.has(invoice)||
       !inWeek(l.service_date,week)||l.basis!=='office_paid'||l.load_type!=='FREIGHT'||
       !['assigned','picked_up','delivered','closed'].includes(l.status)||l.cancelled_at||
       data.pending_loads.some(p=>p.id===l.id))
      throw Error('Review office invoices');
    const amount=safeCents(l.gross_cents,'office invoice');
    if(amount<=0)throw Error('Review office gross');
    officeGross+=amount;
    loads.add(l.id);
    loadNumbers.add(number);
    invoices.add(invoice);
  }
  if(checkedGross+officeGross!==gross)throw Error('Recorded loads do not match revenue');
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
    {id:'gross',label:'Document-verified freight',note:data.verified_loads.length+' verified this week',cents:checkedGross},
    ...(officeLoads.length?[{id:'office',label:'Office-recorded freight',
      note:officeLoads.length+' marked paid by the office · Funding unverified',cents:officeGross}]:[]),
    {id:'fee',label:'Narta commission',note:'Own truck · no owner-op fee',cents:0},
    {id:'fuel',label:'Fuel',note:fuelCount+' recorded charges',cents:categories.fuel===0?0:-categories.fuel},
    {id:'insurance',label:'Insurance',note:categories.insurance?'Recorded cost':'No cost recorded yet',cents:-categories.insurance||0},
    {id:'eld',label:'ELD',note:categories.eld?'Actual provider bill':'Monthly · only when billed',cents:-categories.eld||0},
    ...(categories.other?[{id:'other',label:'Other expenses',note:'Repairs, tolls and recorded costs',cents:-categories.other}]:[]),
    ...(categories.credit?[{id:'credits',label:'Credits / refunds',note:'Recorded offsets',cents:categories.credit}]:[]),
  ];
  if(rows.reduce((sum,row)=>sum+row.cents,0)!==net)
    throw Error('Truck earnings overview does not match recorded margin');
  // Count physical deliveries only. Include recorded office deliveries when
  // the underlying status still lags, without counting a verified TONU.
  const deliveries=new Set([...data.verified_loads.filter(l=>l.load_type==='FREIGHT'),...officeLoads,
    ...data.pending_loads.filter(l=>['delivered','closed'].includes(l.status))].map(l=>l.id));
  return {operatorId:data.operator_id,rows,netCents:net,grossCents:gross,expenseCents:expense,
    loadCount:loads.size,deliveryCount:deliveries.size,fuelCount,verifiedLoads:data.verified_loads,officeLoads,
    pendingLoads:data.pending_loads,expenses:charges,fuelReceipts:data.fuel_receipts,
    unmatchedReceipts:unmatched,week};
}
