// A folder launch records the driver's destination. Its requested type is a hint
// for the selector; neither value is evidence about the contents of the file.
export function folderScanRequest(context) {
  if (!context?.folderId || !context.loadNo) return null;
  const loadNo = String(context.loadNo).trim();
  const prefix = context.shipmentReference ? 'shipment:' : 'load:';
  if (context.folderId !== prefix + loadNo || (context.shipmentReference && context.shipmentReference !== loadNo)) return null;
  return {loadNo, shipment:Boolean(context.shipmentReference), kind:context.kind || 'auto', folderLoadId:context.folderLoadId || ''};
}

export function sameStoredFolder(request,store) {
  if (!request?.folderLoadId) return true;
  const matches=(store?.loads || []).filter(load =>
    String(load.loadNo || load.canonicalLoadNo || '').trim().toUpperCase() === request.loadNo.toUpperCase()
    && !load.deleted && !load.deletedAt && !/^(deleted|removed|superseded)$/i.test(load.status || ''));
  return matches.length===1 && matches[0].id===request.folderLoadId;
}

// The legacy candidate list omits completed manual loads without a Ratecon.
export function restoredFolderNumber(document,store,number,legacyNumber) {
  const filing=document.folderScanFiling || document.extracted?.folderScanFiling;
  if (!filing || filing.folderId!=='load:'+number) return legacyNumber;
  const request={loadNo:number,folderLoadId:filing.folderLoadId};
  if (!sameStoredFolder(request,store)) return '';
  const rows=(store.loads || []).filter(load => String(load.loadNo || load.canonicalLoadNo || '').trim().toUpperCase()===number);
  return legacyNumber || (rows.length===1 && !rows[0].deleted && !rows[0].deletedAt && !/^(deleted|removed|superseded)$/i.test(rows[0].status || '') ? number : '');
}

export function folderScanLabel(request, selectedType, labelFor) {
  if (!request) return '';
  const kind = selectedType || request.kind;
  const label = {auto:'Add document', pod:'POD', other:'Document for review', bol:'Pickup BOL', rate_confirmation:'Ratecon'}[kind] || labelFor(kind);
  return (request.shipment ? 'Shipment / BOL #' : 'Load #') + request.loadNo + ' · ' + label;
}

export function folderReviewReason({request, selectedType, analysis, documentDate, readingReady, machineFolder, actualFolder, folderCandidate, readerResult}) {
  if (!request) return '';
  if (!actualFolder || actualFolder !== request.loadNo) return 'The selected folder needs to be checked.';
  if (analysis?.scanMeta?.folderOriginalOnly) return 'The original could not be read.';
  const evidence = analysis?.typeEvidenceV110334;
  if (!documentDate || !selectedType || selectedType === 'other' || evidence?.mixedDocuments || evidence?.attachmentReview?.required || analysis?.pageReadingV110328?.unreadablePages?.length)
    return 'The document type or details need review.';
  const normalize=value=>String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
  const aliases=(folderCandidate?.aliases || []).filter(alias=>['load_number','order_number','leg_number'].includes(alias.kind) && alias.source!=='load_info');
  const folderNumbers=new Set([actualFolder,...aliases.map(alias=>alias.value)].map(normalize));
  const group=readerResult?.documents?.find(item=>item.id===readerResult.automaticReading?.groupId);
  const loadField=group?.fields?.loadNumber;
  const confirmedNumber=readingReady && loadField?.status==='confirmed' ? loadField.value : '';
  if ([analysis?.fields?.loadNo,confirmedNumber].some(value=>normalize(value) && !folderNumbers.has(normalize(value))))
    return 'The original refers to a different folder.';
  if (readingReady) {
    if (machineFolder && machineFolder.loadNo !== actualFolder) return 'The original refers to a different folder.';
    if (['pod','delivery_receipt','bol','rate_confirmation','load_tender','delivery_order','load_invoice'].includes(selectedType) && !machineFolder)
      return 'Check the document and its load reference.';
    if (!(selectedType === 'rate_confirmation' && request.shipment)) return '';
  }
  // A POD heading and an OCR confidence score cannot verify receiver acknowledgement.
  if (selectedType === 'pod' || selectedType === 'delivery_receipt') return 'Check the delivery acknowledgement and load reference.';
  if (selectedType === 'rate_confirmation' && request.shipment) return 'Check the broker load number on the Ratecon.';
  if (!evidence || evidence.typeId !== selectedType || evidence.requiresTypeReview || !(evidence.confidence >= .85))
    return 'The document type needs review.';
  return '';
}
