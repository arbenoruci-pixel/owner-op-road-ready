import {billingLabel,isBilled,readBillingIds} from './companyBilling.js';

// A driver upload can still be pending internal review after an office user
// has recorded an external submission. Never turn that into a second draft.
export function invoiceReview(draft,billing){
  const row=billing?.load_id===draft.load_id?billing:null;
  const correction=draft.status==='correction_review';
  const recorded=isBilled(row)||draft.status==='factoring_recorded'||Boolean(draft.invoice_number?.trim());
  const phase=correction?'correction':recorded?'recorded':!row?'unknown':
    canPrepareDraft(draft,row)?'ready':'review';
  return {phase,label:{correction:'Correction needs office review',recorded:billingLabel(row)||'Invoice on file',
    unknown:'Check billing status',ready:'Ready to review',review:'Needs review'}[phase],
    number:row?.invoice_number||draft.invoice_number||null};
}
export function canPrepareDraft(draft,billing){
  const stops=draft?.deliveries;
  if(!draft?.draft_id||!draft.load_id||draft.status!=='ready'||draft.invoice_number?.trim()||
    billing?.load_id!==draft.load_id||billing.status!=='none'||billing.source==='factoring'||billing.invoice_number||billing.can_edit===false||
    !Number.isSafeInteger(Number(draft.gross_cents))||Number(draft.gross_cents)<=0||
    !draft.broker_name?.trim()||!draft.load_number?.trim()||
    /^(?:TEST-|RR-POD-LIVE-QA-)/i.test(draft.load_number.trim())||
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
export async function withOfficeBilling(client,drafts){
  const ids=[...new Set(drafts.map(d=>d.load_id).filter(Boolean))];
  const billing=await readBillingIds(client,ids).catch(()=>[]);
  const byLoad=new Map(billing.map(b=>[b.load_id,b]));
  return drafts.map(d=>({...d,officeBilling:byLoad.get(d.load_id)||null}));
}
