import {billingLabel,deliveryState,isBilled,readBillingIds} from './companyBilling.js';
import {isTestLoad} from './loadIdentity.js';

// Presentation-only, isolated Echo invoice rehearsal. Never changes real billing.
export function isEchoInvoiceLoad(load){
  const id=load?.load_id??load?.id;
  return id==='55de9a3c-c09c-4712-8e46-4133dbc36e7a'&&
    String(load?.load_number)==='70299718'&&Number(load?.gross_cents)===200000&&
    ['delivered','closed'].includes(load?.load_status??load?.status)&&!load?.cancelled_at;
}
export function isEchoInvoicePreview(load,billing){
  return isEchoInvoiceLoad(load)&&billing?.load_id===(load.load_id??load.id)&&
    billing.status==='invoiced'&&deliveryState(billing)==='failed';
}

// Only a current, exact load-level billing record can establish a billable
// state. A draft, a saved PDF, a legacy reservation and a bank payment are
// different evidence, and a failed submission never becomes a new invoice.
export function invoiceReview(draft,billing){
  const row=billing?.load_id===draft.load_id?billing:null;
  const correction=draft.status==='correction_review';
  const evidence=draft.status==='factoring_recorded'||Boolean(draft.invoice_number?.trim());
  const recorded=isBilled(row)||(!row&&evidence);
  const phase=correction?'correction':recorded?'recorded':!row||evidence?'unknown':
    canPrepareDraft(draft,row)?'ready':'review';
  return {phase,label:{correction:'Correction needs office review',recorded:billingLabel(row)||'Invoice on file · verify status',
    unknown:'Check billing status',ready:'Ready to review',review:'Needs review'}[phase],
    number:row?.invoice_number||draft.invoice_number||null};
}

export function canPrepareDraft(draft,billing){
  const stops=draft?.deliveries;
  if(!draft?.draft_id||!draft.load_id||draft.status!=='ready'||draft.invoice_number?.trim()||
    billing?.load_id!==draft.load_id||billing.status!=='none'||billing.source==='factoring'||billing.invoice_number||billing.can_edit===false||
    draft.invoice_pdf_saved===true||(draft.packet_status!=null&&!['none','retry'].includes(draft.packet_status))||
    !Number.isSafeInteger(Number(draft.gross_cents))||Number(draft.gross_cents)<=0||
    !draft.broker_name?.trim()||!draft.load_number?.trim()||isTestLoad(draft)||
    draft.cancelled_at||draft.load_status==='cancelled'||
    !Array.isArray(draft.blocking_reasons)||draft.blocking_reasons.length||
    !Number.isInteger(stops?.total)||stops.total<1||!Array.isArray(stops.covered)||
    stops.covered.length!==stops.total||stops.missing?.length)return false;
  const assigned=new Set();
  for(const stop of stops.covered){
    const {delivery,document_id}=stop||{};
    if(!Number.isInteger(delivery)||delivery<1||delivery>stops.total||!document_id||assigned.has(delivery))return false;
    assigned.add(delivery);
  }
  return true;
}

// Exactly one queue per load. Never label a transport acceptance as payment.
export function invoiceQueueState(draft){
  if(!draft?.load_id||isTestLoad(draft)||draft.cancelled_at||draft.load_status==='cancelled')
    return {queue:'excluded',state:'excluded',label:'Excluded',rank:99};
  const b=draft.officeBilling?.load_id===draft.load_id?draft.officeBilling:null;
  const {phase}=invoiceReview(draft,b);
  if(phase==='correction')return {queue:'action',state:'correction',label:'Review POD correction',rank:1};
  if(b?.status==='paid')return {queue:'paid',state:'paid',label:'Paid',rank:0};
  if(b?.status==='invoiced'){
    const delivery=deliveryState(b);
    return delivery==='failed'?{queue:'action',state:'failed',label:'Delivery failed · existing invoice',rank:0}:
      {queue:'invoiced',state:delivery==='received'?'received':'submitted',label:billingLabel(b)||'Invoiced',rank:0};
  }
  if(phase==='unknown'||!b)return {queue:'action',state:'check',label:'Check billing status',rank:1};
  if(['sending','review','accepted'].includes(draft.packet_status))
    return {queue:'action',state:'check',label:'Check existing submission',rank:1};
  if(draft.invoice_pdf_saved)return {queue:'action',state:'filed',label:'Saved invoice · check submission',rank:1};
  if(canPrepareDraft(draft,b))return {queue:'action',state:'ready',label:'Ready to invoice',rank:2};
  return {queue:'action',state:'paperwork',label:draft.draft_id?'Review paperwork':'Invoice review record missing',rank:3};
}

export async function withOfficeBilling(client,drafts){
  const ids=[...new Set(drafts.map(d=>d.load_id).filter(Boolean))];
  const chunks=[];for(let i=0;i<ids.length;i+=100)chunks.push(ids.slice(i,i+100));
  const billing=(await Promise.all(chunks.map(group=>readBillingIds(client,group).catch(()=>[])))).flat();
  const byLoad=new Map(billing.map(b=>[b.load_id,b]));
  return drafts.map(d=>({...d,officeBilling:byLoad.get(d.load_id)||null}));
}

// The server's UUID cursor must advance independently of presentation sort.
// Fetch only metadata, never document bytes. An incomplete queue is an error,
// rather than displaying a misleading empty Needs action tab.
export async function readOfficeInvoiceIndex(client,loadId=null){
  let after=null;const seen=new Set(),drafts=[];
  for(let page=0;page<20;page++){
    const {data,error}=await client.rpc('rr_lease_pod_invoice_drafts',{
      p_after_load_id:after,p_limit:100,p_load_id:loadId||null,
    });
    if(error||!Array.isArray(data)||data.length>100)throw Error('Could not check the invoice list.');
    for(const row of data){
      if(!row?.load_id||seen.has(row.load_id)||(loadId&&row.load_id!==loadId))throw Error('Refresh the invoice list.');
      seen.add(row.load_id);drafts.push(row);
    }
    if(loadId||data.length<100)return withOfficeBilling(client,drafts.filter(d=>!isTestLoad(d)&&!d.cancelled_at&&d.load_status!=='cancelled'));
    const next=data.at(-1).load_id;
    if(next===after)throw Error('Invoice list is incomplete. Refresh.');
    after=next;
  }
  throw Error('Invoice list is incomplete. Open an individual load or check the archive.');
}
