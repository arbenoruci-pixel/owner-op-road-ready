// Read-only presentation of the exact audited freightWeek numbers.
// This module never changes settlement status, loads, dates or expense entries.
const dollarsAreCents=value=>Number.isSafeInteger(value)&&value>=0;
export function settlementOverview(m,extras=[]){
  if(!m||!Array.isArray(m.lines)||!Array.isArray(extras))throw Error('Missing settlement calculation');
  for(const key of ['grossCents','feeCents','fuelCents','insuranceCents','eldCents','extrasCents','creditsCents','netCents','loadCount','fuelCount']){
    if(!Number.isSafeInteger(m[key])||(key!=='netCents'&&m[key]<0))throw Error('Review settlement '+key);
  }
  const matchingExtra=new Set();
  let monthlyEld=0;
  for(const x of extras){
    if(x?.kind!=='eld'||!dollarsAreCents(Number(x.amount_cents))||!x.amount_cents)continue;
    const line=m.lines.find(row=>row.kind==='deduction'&&row.label===x.description&&
      row.detail==='One time · '+x.reference&&row.amountCents===-Number(x.amount_cents));
    if(line&&!matchingExtra.has(line)){monthlyEld-=line.amountCents;matchingExtra.add(line);}
  }
  const other=m.extrasCents-monthlyEld;
  if(other<0)throw Error('ELD exceeds recorded deductions');
  const fees=m.lines.filter(x=>x.kind==='fee');
  const percentages=[...new Set(fees.map(x=>/^Carrier fee · (\d+(?:\.\d+)?%)$/.exec(x.label)?.[1]).filter(Boolean))];
  const percentage=fees.length>0&&percentages.length===1&&fees.every(x=>x.label.includes('· '+percentages[0]))?percentages[0]:null;
  const carried=m.lines.filter(x=>x.kind==='fuel'&&/carried forward/i.test(x.label)).length;
  const rows=[
    {id:'gross',label:'Completed loads',note:m.loadCount+' delivered',cents:m.grossCents},
    {id:'fee',label:percentage?'Narta fee ('+percentage+')':'Narta carrier fee',note:'Carrier commission',cents:-m.feeCents},
    {id:'fuel',label:'Fuel',note:m.fuelCount+' receipts'+(carried?' · '+carried+' carried forward':''),cents:-m.fuelCents},
    {id:'insurance',label:'Insurance',note:'Weekly',cents:-m.insuranceCents},
    {id:'eld',label:'ELD',note:monthlyEld?'Monthly provider invoice':m.eldCents?'Existing scheduled charge':'Monthly · only when billed',cents:m.eldCents+monthlyEld===0?0:-(m.eldCents+monthlyEld)},
    ...(other?[{id:'other',label:'Other deductions',note:'One-time charges',cents:-other}]:[]),
    ...(m.creditsCents?[{id:'credits',label:'Credits / reimbursements',note:'Added to driver pay',cents:m.creditsCents}]:[]),
  ];
  if(rows.reduce((total,row)=>total+row.cents,0)!==m.netCents)
    throw Error('Settlement display does not match the ledger total');
  return {rows,netCents:m.netCents};
}
