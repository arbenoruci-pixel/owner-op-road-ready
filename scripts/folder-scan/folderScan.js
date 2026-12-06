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

const normalize=value=>String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
const bolAlias=alias=>['bol_number','bol'].includes(alias.kind) && alias.source!=='load_info';

// Check the actual page and OCR slice before relying on a printed reference.
// A copied field value or a folder selected by the driver is insufficient.
function printedReference(page,field,label) {
  if (field?.status!=='supported' || field.issues?.length || !field.value) return '';
  const found=field.candidates?.some(candidate=>candidate.value===field.value && candidate.evidence?.some(ref=>{
    const observation=page.observations.find(o=>o.id===ref.observationId);
    const line=observation?.lines.find(l=>l.id===ref.lineId);
    return line && ref.pageId===page.id && ref.sourceImageId===observation.sourceImageId &&
      !ref.matchIssue && (line.confidence==null || line.confidence>=.8) &&
      label.test(line.text.slice(0,ref.start)) && line.text.slice(ref.start,ref.end)===ref.quote && ref.quote===field.value;
  }));
  return found ? normalize(field.value) : '';
}

// A driver can resolve a disputed character on the original. Recheck the
// labeled OCR slices here so a typed value or a copied correction cannot file.
function printedBolChoice(documentId,page,candidate,ref) {
  const value=candidate.value;
  if (!value || value!==candidate.rawValue || value!==ref?.quote || ref.matchIssue ||
      ref.pageId!==page.id || ref.pageNumber!==page.number || !Number.isInteger(ref.start) ||
      !Number.isInteger(ref.end) || ref.start<0 || ref.end!==ref.start+value.length) return false;
  const observation=page.observations.find(o=>o.id===ref.observationId);
  const line=observation?.lines.find(l=>l.id===ref.lineId);
  if (!line || ref.sourceImageId!==observation.sourceImageId || ref.source!==observation.source ||
      ref.sourceImageId!==documentId+':'+page.id+':'+observation.id || observation.id==='original' ||
      line.text.slice(ref.start,ref.end)!==value || line.text.slice(ref.end).trim()) return false;
  const prefix=line.text.slice(0,ref.start).trim();
  const label=/^(?:BOL|B\/L|BILL\s+(?:OF|PF|F)\s+LADING)\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?$/i;
  if (label.test(prefix)) return true;
  // Some phone passes split "Bill" from "Lading No." or separate the ID.
  // Use only the recorded label from this same observation and header row.
  const box=line.box;
  if (!box || box.y>=.24 || box.x<=.37 || (prefix && !/^LADING\s+(?:NO\.?|NUMBER|#)\s*:?$/i.test(prefix))) return false;
  return candidate.labelEvidence?.some(e=>{
    if (e.observationId!==observation.id || e.sourceImageId!==observation.sourceImageId ||
        e.pageId!==page.id || e.pageNumber!==page.number || e.matchIssue) return false;
    const left=observation.lines.find(l=>l.id===e.lineId);
    return left?.box && left.text===e.quote && e.start===0 && e.end===left.text.length &&
      left.box.x+left.box.width<=box.x && Math.abs(left.box.y+left.box.height/2-box.y-box.height/2)<.009 &&
      (prefix ? /^Bill$/i.test(left.text) : label.test(left.text));
  });
}

// Two image reads can establish the shipment number independently of a
// missing delivery date. The caller still requires a human POD decision and
// delivery date on the same original and an unambiguous folder match.
function machineBolReference(result,group,page,onPage) {
  const proof=result.automaticReading,{correction:c,value,issues,candidates}=group.fields.bolNumber;
  const source=c?.sourcePage;
  if (proof?.needsDeliveryReview!==true || proof.ready!==false || proof.origin!=='machine' ||
      proof.kind!=='pod' || proof.filingType!=='pod' || !['bol','pod'].includes(proof.reportedKind) ||
      proof.filingScope!=='shipment_document' || proof.deliveryStatus!=='unverified' ||
      proof.method!=='two_independent_image_reads' || proof.passes!==2 ||
      proof.documentId!==result.documentId || proof.groupId!==group.id || proof.pageId!==page.id ||
      !onPage(source) || source.boxScope!=='page' || source.sourceImageId!==proof.sourceImageId ||
      !/^[a-f0-9]{64}$/.test(proof.originalHash) || proof.originalHash!==source.originalHash ||
      !/^[a-f0-9]{64}$/.test(proof.imageHash) || proof.imageHash!==source.imageHash ||
      !Number.isInteger(proof.revision) || proof.revision<1 || !(result.reviewRevision>=proof.revision+2) ||
      !value || issues?.length || group.reference!==value || c.method!==proof.method ||
      c.confirmed!==true || c.documentId!==result.documentId || c.groupId!==group.id ||
      c.field!=='bolNumber' || c.rawValue!==value || c.value!==value ||
      candidates?.some(candidate=>candidate.value && normalize(candidate.value)!==normalize(value)) ||
      !Array.isArray(c.visualQuotes) || c.visualQuotes.length!==2) return '';
  const label=/^(?:(?:BILL\s+OF\s+)?LADING|BOL|B\/L)\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?\s*$/i;
  return c.visualQuotes.every(quote=>{
    if (typeof quote!=='string') return false;
    const text=quote.trim();
    return text.endsWith(value) && label.test(text.slice(0,-value.length));
  }) ? normalize(value) : '';
}

function confirmedBolReference(result,group,page,onPage) {
  const field=group.fields.bolNumber,{correction,candidates,value}=field;
  if (correction?.origin==='machine') return machineBolReference(result,group,page,onPage);
  if (!value || field.issues?.length || group.reference!==value || correction?.origin!=='human' ||
      correction.confirmed!==true || correction.documentId!==result.documentId || correction.groupId!==group.id ||
      correction.field!=='bolNumber' || correction.rawValue!==value || correction.value!==value ||
      correction.sourceQuote!==value || !onPage(correction.sourcePage) || correction.sourcePage.boxScope!=='page' ||
      !Array.isArray(candidates) || !Array.isArray(result.corrections)) return '';
  const last=result.corrections.filter(c=>c.groupId===group.id && c.field==='bolNumber').at(-1);
  if (JSON.stringify(last)!==JSON.stringify(correction)) return '';
  const choices=new Set();
  let selected=false;
  for (const candidate of candidates) {
    if (!/\d/.test(candidate.value) || candidate.value.length>40) continue;
    for (const ref of candidate.evidence || []) {
      if (!printedBolChoice(result.documentId,page,candidate,ref)) continue;
      choices.add(candidate.value);
      if (candidate.value===value && JSON.stringify(ref)===JSON.stringify(correction.evidence)) selected=true;
    }
  }
  return selected && choices.size>=2 && choices.size<=4 ? normalize(value) : '';
}

// Re-check the exact split header on two source images when visual
// checking was unavailable. Each number needs its own adjacent label.
function splitHeaderReference(page,field){
  if(field?.supportMethod!=='lading_header'||field.status!=='supported'||field.issues?.length||
     !/^\d{6,20}$/.test(field.value)||field.candidates?.length!==1)return '';
  const [candidate]=field.candidates;
  if(candidate.value!==field.value)return '';
  const sources=new Set();
  for(const e of candidate.evidence||[]){
    const read=page.observations.find(o=>o.id===e.observationId&&o.sourceImageId===e.sourceImageId);
    const number=read?.lines.find(l=>l.id===e.lineId);
    if(!number?.box||!read.sourceImageId||number.text!==field.value||e.pageId!==page.id||number.confidence<.85||
        e.quote!==number.text||e.start!==0||e.end!==number.text.length)continue;
    const labels=read.lines.filter(l=>l.box&&l.box.y<.18&&l.box.x>.5&&/^Lading No\.?:?$/i.test(l.text));
    const [label]=labels;
    if(labels.length===1&&label.confidence>=.85&&label.box.x+label.box.width<=number.box.x&&
       Math.abs(label.box.y-number.box.y)<.009&&candidate.labelEvidence?.some(r=>r.observationId===read.id&&r.lineId===label.id&&r.quote===label.text))
      sources.add(read.sourceImageId);
  }
  return sources.size>=2?field.value:'';
}

function reviewedPodMatches(result,folder,candidates,date,raw,folderNumbers) {
  if (result?.engine!=='owned-smart-reader' || !result.documentId || result.pageCount!==1 ||
      result.pages?.length!==1 || result.documents?.length!==1 || result.automaticReading?.ready ||
      result.automaticReading?.issues?.includes('mixed_documents') ||
      result.automaticReading?.unresolved?.some(key=>['bolNumber','loadNumber'].includes(key)) ||
      !folder || !Array.isArray(candidates) || (raw?.references!=null && !Array.isArray(raw.references))) return false;
  const [group]=result.documents,[page]=result.pages,decision=group.typeCorrection;
  const original=result.documentId+':'+page.id+':original';
  const onPage=source=>source?.pageId===page.id && source.sourceImageId===original && source.pageNumber===page.number;
  const proof=result.automaticReading;
  if (proof && ((proof.documentId && proof.documentId!==result.documentId) || (proof.groupId && proof.groupId!==group.id) ||
      (proof.sourceImageId && proof.sourceImageId!==original))) return false;
  if (group.kind!=='pod' || group.boundaryReview || group.pageIds?.length!==1 || group.pageIds[0]!==page.id ||
      decision?.origin!=='human' || decision.confirmed!==true || decision.kind!=='pod' || decision.delivery!=='receiver_signed' ||
      !onPage(decision.sourcePage) || !page.observations?.some(o=>o.sourceImageId===original)) return false;
  const {deliveryDate,bolNumber,loadNumber,shipmentNumber}=group.fields;
  const correction=deliveryDate?.correction;
  if (deliveryDate?.status!=='confirmed' || deliveryDate.value!==date || correction?.origin!=='human' ||
      correction.confirmed!==true || correction.documentId!==result.documentId || correction.groupId!==group.id ||
      correction.field!=='deliveryDate' || correction.value!==date || !onPage(correction.sourcePage) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date || (folder.deliveryDate && folder.deliveryDate!==date)) return false;

  const bol=bolNumber?.status==='confirmed' ? confirmedBolReference(result,group,page,onPage) :
    splitHeaderReference(page,bolNumber)||printedReference(page,bolNumber,/^\s*(?:BOL|B\/L|BILL OF LADING)\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?\s*$/i);
  if (bol.length<4 || !/\d/.test(bol) || normalize(group.reference)!==bol || folder.shipmentAmbiguous ||
      folder.brokerIdentityConflict || (raw?.bolNo && normalize(raw.bolNo)!==bol)) return false;
  const matches=candidates.filter(c=>
    c.aliases?.some(a=>bolAlias(a) && normalize(a.value)===bol) ||
    c.stops?.some(stop=>normalize(stop.bolNumber || stop.bolNo)===bol) ||
    (c.shipmentFiling && normalize(c.shipmentReference)===bol));
  if (matches.length!==1 || matches[0]!==folder) return false;
  if (loadNumber?.status==='needs_review' || (loadNumber?.value && !folderNumbers.has(normalize(loadNumber.value)))) return false;
  // Older scans may have mistaken a short-form Shipment label for Load.
  const shipment=!loadNumber?.value && printedReference(page,shipmentNumber,/^\s*SHIPMENT\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?\s*$/i);
  const loadMatches=value=>!normalize(value) || folderNumbers.has(normalize(value)) || normalize(value)===shipment;
  return loadMatches(raw?.loadNo) && (raw?.references || []).every(ref=>
    ref && (ref.kind==='load_number' ? loadMatches(ref.value) : !bolAlias(ref) || normalize(ref.value)===bol));
}

export function folderReviewReason({request, selectedType, analysis, documentDate, readingReady, machineFolder, actualFolder, folderCandidate, folderCandidates, readerResult}) {
  if (!request) return '';
  if (!actualFolder || actualFolder !== request.loadNo) return 'The selected folder needs to be checked.';
  if (analysis?.scanMeta?.folderOriginalOnly) return 'The original could not be read.';
  const evidence = analysis?.typeEvidenceV110334;
  if (!documentDate || !selectedType || selectedType === 'other' || evidence?.mixedDocuments || evidence?.attachmentReview?.required || analysis?.pageReadingV110328?.unreadablePages?.length)
    return 'The document type or details need review.';
  const aliases=(folderCandidate?.aliases || []).filter(alias=>['load_number','order_number','leg_number'].includes(alias.kind) && alias.source!=='load_info');
  const folderNumbers=new Set([actualFolder,...aliases.map(alias=>alias.value)].map(normalize));
  if (selectedType==='pod' && !readingReady && folderCandidate?.loadNo===actualFolder &&
      reviewedPodMatches(readerResult,folderCandidate,folderCandidates,documentDate,analysis?.fields,folderNumbers)) return '';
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
