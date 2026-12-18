// Route office originals through the same reviewed evidence boundary, including
// originals imported with existing owner-upload provenance.
export function podApprovalRpc(doc){
  return ['office_file','owner_upload'].includes(doc?.source_kind)
    ? 'rr_company_confirm_office_pod' : 'rr_company_confirm_pod';
}

export function canFileSupportingPhoto(doc){
  return doc?.source_kind==='driver_upload' && doc.review_status==='PENDING' &&
    !doc.addendum && !doc.verified_for_billing && !doc.assigned?.length &&
    ['image/jpeg','image/png','image/webp'].includes(doc.mime_type);
}
