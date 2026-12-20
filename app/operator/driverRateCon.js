// Only use the rows already released to this workspace. Never substitute a
// previous revision or a different load's document while a card refreshes.
export function currentRateConPdf(documents,loadId) {
  return documents?.find(doc=>doc.load_id===loadId && doc.kind==='ratecon' &&
    doc.is_ready && doc.is_current && doc.mime_type==='application/pdf');
}
