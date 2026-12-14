// Shared browser/server readiness checks. No records or external effects.
function isTestLoad(load){
  return load?.broker_rules?.testOnly===true||load?.broker_rules?.testOnly==='true'||
    /^(?:TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)/i.test(String(load?.load_number??load?.loadNumber??'').trim());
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

