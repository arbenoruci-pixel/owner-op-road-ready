import {isTestLoad} from './loadIdentity.js';

// Only office-confirmed submissions and payments receive a billing badge.
// A request, invoice file and completed trip are independent of that evidence.
export const isBilled=row=>row?.status==='invoiced'||row?.status==='paid';
export function deliveryState(row){
  if(row?.status!=='invoiced')return null;
  return row.firstlineDelivery??(row.source==='outlook'?'pending':null);
}
export function billingLabel(row){
  if(row?.status==='paid')return 'Paid';
  if(row?.status!=='invoiced')return '';
  const delivery=deliveryState(row);
  if(delivery==='received')return 'Received by FirstLine';
  if(delivery==='failed')return 'Invoice email failed';
  return delivery==='pending'?'Waiting for FirstLine':'Invoiced';
}
export async function readCompanyBilling(client,loads,read){
  const ids=[...new Set(loads.filter(l=>l.id&&l.load_type==='FREIGHT'&&l.billing_channel==='FIRSTLINE_FACTORED'&&
    !isTestLoad(l)&&!l.cancelled_at&&['assigned','picked_up','delivered','closed'].includes(l.status)).map(l=>l.id))];
  return readBillingIds(client,ids,read);
}
export async function readBillingIds(client,ids,read=start=>start()){
  if(!ids.length)return [];
  if(ids.length>200)throw Error('Too many loads for one billing check.');
  const {data,error}=await read(()=>client.rpc('rr_company_billing_status',{p_load_ids:ids}));
  if(error||!Array.isArray(data))throw Error('Billing status unavailable.');
  const seen=new Set();
  for(const row of data){
    if(!ids.includes(row?.load_id)||seen.has(row.load_id)||!['none','invoiced','paid'].includes(row.status)||
      (row.firstlineDelivery!=null&&(!['pending','received','failed'].includes(row.firstlineDelivery)||row.status!=='invoiced'))||
      (row.canConfirmDelivery!=null&&typeof row.canConfirmDelivery!=='boolean')||
      !Number.isSafeInteger(row.revision)||row.revision<0||typeof row.can_edit!=='boolean'){
      throw Error('Could not verify billing status.');
    }
    seen.add(row.load_id);
  }
  return data;
}
