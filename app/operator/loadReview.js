// The office checks are read-only. "Complete" is an evidence summary, never
// permission to send, post a payment, change a stop or close a receivable.
const rules={
  active_billed:'Compare open stops with the existing invoice',
  ratecon_missing:'Attach the current rate confirmation',
  bol_unlinked:'Link the pickup BOL',pod_unlinked:'Link the signed POD to the delivery',
  appointment_review:'Check the appointment and arrival',
  stop_finish_pending:'Verify stop completion',clearance_pending:'Verify broker clearance',
  detention_contact:'Confirm detention notice with the broker',
  broker_task_unconfirmed:'Verify the driver’s broker instructions',
  lumper_unapproved:'Verify lumper reimbursement and revised rate',
  invoice_not_submitted:'Check invoice readiness',factor_receipt_pending:'Check FirstLine receipt',
  payment_deadline:'Check the driver payment deadline',temperature_conflict:'Verify the temperature instructions',
};
export const payments={none:'Not invoiced',submitted:'Submitted',received:'Received by FirstLine',
  processing:'Processing',paid:'Funding verified',manual_paid:'Paid · office record',review:'Check payment'};
export const payouts={na:'Company truck',paid:'Driver paid',draft:'Settlement draft',unsettled:'Settlement pending',review:'Check driver pay'};
export const trips={assigned:'Assigned',picked_up:'In transit',delivered:'Delivered',closed:'Delivered'};
export const groups={review:'Review',waiting:'In progress',costs:'Costs',history:'Records',complete:'Complete'};
export const dollars=c=>Number.isSafeInteger(c)?(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
export function cents(s){
  const value=String(s??'').trim();
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(value))throw Error('Use dollars and cents. Enter 0 only for a confirmed zero.');
  const [units,fraction='']=value.split('.');
  const n=Number(units)*100+Number(fraction.padEnd(2,'0'));
  if(n>100000000)throw Error('Check the amount.');
  return n;
}
export function costInput(row,form){
  const m=row.money;
  const a={p_fuel:cents(form.get('fuel')),p_tolls:cents(form.get('tolls')),p_fee:m.feeCents==null?cents(form.get('fee')):0,p_other:cents(form.get('other'))};
  if(!row.id||!m.basis||!Number.isSafeInteger(m.version)||!Number.isSafeInteger(m.marginCents))throw Error('Refresh the load.');
  return {...a,p_load:row.id,p_version:m.version,p_basis:m.basis};
}
export function reviewTrip(row){
  const {money:m,dispatch:d,coverage:c,docs}=row;
  if(!m||!d||!c||!docs||!Array.isArray(d.actions)||!Array.isArray(row.rules)||
    !Object.hasOwn(payments,m.payment)||!Object.hasOwn(payouts,m.driverPay)||!Object.hasOwn(trips,row.trip))
    throw Error('Incomplete load check');
  const delivered=['delivered','closed'].includes(row.trip);
  const paid=['manual_paid','paid'].includes(m.payment);
  const records=[],pending=[];
  const pastArrival=!!row.priorArrivalJob&&delivered&&row.actualDate&&d.holds===1&&
    row.partial===false&&!c.terminalOpen&&!row.correction&&!row.returnOpen&&!docs.pending&&
    c.drops>0&&c.drops===c.pods&&m.invoiceCents>0;
  const actions=new Set(d.actions);
  if(pastArrival){
    // A matching manually handled POD supersedes only that stop's arrival reminder.
    for(const label of ['Review held broker email before sending','Check the broker thread and team',
      'Verify Reply All recipients','Confirm the booking email thread'])actions.delete(label);
    records.push('Delivery arrival held earlier · POD handled by the office');
  }
  if(d.detention==='denied')records.push('Broker denied detention');
  const queued=['waiting','queued','preparing','ready','sending','pending','submitted','processing'].includes(row.queue);
  if(row.partial!==false)actions.add('Check the full route');
  if(row.returnOpen)actions.add(m.invoiceCents?'Check return against the existing invoice':'Resolve the return before invoicing');
  if(!pastArrival&&row.mailReview&&!d.holds&&!['missing','review','unverified'].includes(d.route))actions.add('Check prior broker mail before retrying');
  if(d.holds&&!pastArrival&&!d.actions.length)actions.add('Review broker mail on hold');
  if(row.poReview)actions.add('Verify PO numbers');
  if(row.bolReview)actions.add('Compare the BOL and rate confirmation');
  if(row.correction)actions.add('Review the document correction');
  if(docs.pending)pending.push('Uploads pending');
  if(!docs.ratecon)actions.add(rules.ratecon_missing);
  if(delivered){
    if(!row.actualDate)actions.add('Check the delivery date');
    if(c.terminalOpen)actions.add('Check the remaining stop');
    if(!c.pickups||c.bols!==c.pickups)actions.add(rules.bol_unlinked);
    if(!c.drops||c.pods!==c.drops)actions.add(rules.pod_unlinked);
    if(m.payment==='none'&&!row.returnOpen){
      if(queued)pending.push('Invoice in progress');
      else actions.add(rules.invoice_not_submitted);
    }
    if(m.driverPay==='unsettled'||m.driverPay==='draft')pending.push(payouts[m.driverPay]);
  }else{
    if(m.invoiceCents)actions.add(rules.active_billed);
    pending.push(trips[row.trip]);
  }
  for(const code of row.rules){
    if(code==='invoice_not_submitted'&&(queued||row.returnOpen))continue;
    if(code==='lumper_unapproved'&&d.lumperCents&&(d.revisedRate==='pending'||d.revisedRate==='review'))continue;
    if(code==='factor_receipt_pending'&&paid&&!row.correction)continue;
    actions.add(rules[code]||'Verify '+String(code).replaceAll('_',' '));
  }
  if(d.revisedRate==='pending')pending.push('Revised rate pending');
  if(m.payment==='review')actions.add('Reconcile funding and invoice');
  if(m.differenceCents)actions.add((m.differenceCents>0?'Short by ':'Over by ')+dollars(Math.abs(m.differenceCents)));
  if(m.driverPay==='review')actions.add(payouts.review);
  if(m.costsStale)actions.add('Recheck costs after a change');
  if(m.invoiceCents&&!Number.isSafeInteger(m.marginCents)&&delivered)actions.add('Check rate, receipts and driver share');
  if(!paid&&m.payment!=='none'&&m.payment!=='review')pending.push(payments[m.payment]);
  if(paid&&(!Number.isSafeInteger(m.invoiceCents)||m.invoiceCents<=0))actions.add('Check the invoice amount');
  const costs=m.missingCosts!==false||!Number.isSafeInteger(m.profitCents);
  // Keep old pickup paperwork on the trip. Leave corrections, POD and payment issues visible.
  if(paid&&delivered&&row.actualDate&&row.partial===false&&!c.terminalOpen&&!row.correction&&
    !row.returnOpen&&!row.bolReview&&!row.poReview&&c.drops>0&&c.pods===c.drops&&
    !docs.pending&&actions.delete(rules.bol_unlinked)){
    records.push('Paid · pickup BOL not linked');
  }
  // Preserve old, unlinked paperwork without paging dispatch for a paid trip.
  const historical=paid&&delivered&&!row.rules.length&&!pending.length&&actions.size>0&&
    [...actions].every(a=>[rules.bol_unlinked,rules.pod_unlinked,'Check prior broker mail before retrying'].includes(a));
  const group=historical?'history':actions.size?'review':pending.length||!paid?'waiting':records.length?'history':costs?'costs':'complete';
  return {...row,group,records,priorArrivalJob:pastArrival?row.priorArrivalJob:null,actions:[...actions],pending};
}
export function loadReport(data){
  if(!Array.isArray(data?.rows)||!Number.isFinite(Date.parse(data.at)))throw Error('Check unavailable');
  const seen=new Set();
  const rows=data.rows.map(row=>{
    if(!row?.id||!row.operatorId||seen.has(row.id))throw Error('Refresh the load list');
    seen.add(row.id);return reviewTrip(row);
  });
  return {rows,at:data.at,truncated:data.truncated!==false};
}
