import {billingLabel,deliveryState,isBilled} from './companyBilling.js';
import {invoiceQueueState} from './officeInvoices.js';
import {reconciliationInfo,reconciliationLabel} from './invoiceReconciliation.js';
import {newestInvoiceFirst} from './invoiceSort.js';

export const invoiceGroups={
  failed:'Invoice email failed',
  pending:'Waiting for FirstLine',
  received:'Received by FirstLine',
  invoiced:'Invoiced only',
  paid:'Paid',
  action:'Needs review',
};

// A missing amount must never quietly reduce the total to the sum of the other rows.
function total(rows){
  let cents=0;
  for(const row of rows){
    if(!Number.isSafeInteger(row.cents)||row.cents<=0)return null;
    cents+=row.cents;
  }
  return Number.isSafeInteger(cents)?cents:null;
}

// Use the same company-scoped snapshot as Today. Never fetch files or infer a
// payment from a POD, an invoice PDF, a FirstLine receipt or a driver settlement.
export function companyInvoiceOverview(today,data,query=''){
  const drafts=new Map((data.drafts||[]).map(d=>[d.load_id,d]));
  const q=query.trim().toLowerCase();
  const rows=[],seen=new Set();
  let partial=Boolean(data.activeUnavailable||data.billingUnavailable||
    data.warnings?.some(w=>/load details|invoice|open loads/i.test(w)));
  for(const driver of today.drivers){
    for(const load of driver.loads){
      if(load.billing_channel!=='FIRSTLINE_FACTORED'||load.status==='staging'||seen.has(load.id))continue;
      seen.add(load.id);
      const bill=!data.billingUnavailable&&load.billing?.load_id===load.id?load.billing:null;
      if(!bill)partial=true;
      const candidate=drafts.get(load.id);
      const draft=!candidate?.operator_id||candidate.operator_id===driver.operatorId?candidate:null;
      if(candidate&&!draft)partial=true;
      if(!draft&&!isBilled(bill))continue;
      const state=draft&&invoiceQueueState({...draft,officeBilling:bill});
      if(state?.queue==='excluded')continue;
      // Keep an existing correction visible without moving a paid load into
      // the open amount. A draft with no verified billing stays out of totals.
      const group=isBilled(bill)?deliveryState(bill)||bill.status:'action';
      const review=state?.state==='correction'||group==='action'||group==='failed';
      const reconciliation=reconciliationInfo(bill);
      const label=[billingLabel(bill),reconciliationLabel(reconciliation),review&&state?.state!=='failed'&&state?.label].filter(Boolean).join(' · ');
      const number=bill?.invoice_number||(!bill?draft?.invoice_number:null);
      const amount=draft?.invoice_number&&number&&draft.invoice_number!==number?null:draft?.gross_cents;
      if(q&&![driver.name,driver.operator.company_name,'#'+load.load_number,load.broker_name,
        load.pickup_address,load.delivery_address,number&&'#'+number,label,invoiceGroups[group]]
        .some(v=>v&&String(v).toLowerCase().includes(q)))continue;
      rows.push({load_id:load.id,load_number:load.load_number,operatorId:driver.operatorId,
        driver:driver.name,broker:load.broker_name,group,label,number,review,reconciliation,
        invoiceDate:bill?.invoiced_at,
        updated_at:bill?.invoiced_at||draft?.updated_at||load.updated_at,
        cents:reconciliation?.cents??bill?.invoice_total_cents??amount??load.gross_cents});
    }
  }
  const groups=Object.keys(invoiceGroups).map(key=>{
    const matching=rows.filter(row=>row.group===key);
    return {key,count:matching.length,cents:key==='action'?null:total(matching)};
  }).filter(group=>group.count);
  const open=rows.filter(row=>row.group!=='paid'&&row.group!=='action');
  return {rows:newestInvoiceFirst(rows),groups,partial,openCount:open.length,openCents:total(open)};
}
