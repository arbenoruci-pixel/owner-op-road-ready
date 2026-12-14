const states=new Set(['none','pending','preparing','ready','held','sending','submitted','review']);
export const automaticInvoiceHold='Check automatic submission before sending another copy.';
export function automaticInvoiceState(value,loadId){
 if(typeof value?.owner!=='boolean'||typeof value.enabled!=='boolean'||value.future_only!==true||
   value.recipient!=='ffg@firstlinefundinggroup.com'||!Array.isArray(value.loads)||value.loads.length!==1)return null;
 const row=value.loads[0];
 if(row?.load_id!==loadId||!states.has(row.status)||!Array.isArray(row.blocking_reasons)||
   row.blocking_reasons.some(x=>typeof x!=='string')||
   ['manual_allowed','can_review','can_revoke'].some(k=>typeof row[k]!=='boolean')||
   (!value.owner&&(row.can_review||row.can_revoke)))return null;
 return {...row,enabled:value.enabled};
}
export async function readAutomaticInvoice(client,loadId){
 try{
  const {data,error}=await client.rpc('rr_company_auto_invoice_status',{p_load_id:loadId});
  return error?null:automaticInvoiceState(data,loadId);
 }catch{return null;}
}
export function automaticInvoiceReasons(reasons){
 const labels={future_delivery_required:'Automatic sending applies to deliveries completed after it was enabled.',
  signed_documents_and_charges_review_required:'Review the signed documents and all invoice charges.',
  approved_rate_and_pods_required:'Approve the current rate confirmation and every signed POD.',
  charges_review_required:'Review the freight and lumper charges.',driver_lumper_report_changed:'The driver’s lumper report changed. Refresh the invoice.',
  source_changed:'Documents changed. Refresh and review the current packet.',document_unavailable:'A saved document is unavailable.',
  unsupported_document:'Automatic sending requires saved PDF documents.',packet_too_large:'This packet needs manual email preparation.',
  existing_invoice_requires_review:'Check the existing invoice submission.',owner_revoked:'Automatic approval canceled for this invoice.',
  submission_uncertain:automaticInvoiceHold};
 return [...new Set((reasons||[]).map(x=>labels[x]||'Review the current invoice requirements.'))].join(' ');
}
