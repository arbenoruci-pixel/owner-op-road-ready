import {PROFILES} from '../../../../packages/smart-reader-core/src/profiles.js';

// Accept both a live reader result and a compact reading saved with the original.
export function readerGroups(reading) {
  return (reading?.documents || []).map(group => {
    const numbers = group.sourcePageNumbers || group.pages || (group.pageIds || []).map(id => reading.pages?.find(p => p.id === id)?.number);
    return {...group, numbers: numbers.filter(n => Number.isInteger(n) && n > 0)};
  });
}

export function pageLabel(numbers) {
  const ranges = [];
  for (const n of numbers) {
    const prev = ranges[ranges.length - 1];
    if (prev && n === prev[1] + 1) prev[1] = n;
    else ranges.push([n,n]);
  }
  return (numbers.length === 1 ? 'Page ' : 'Pages ') + ranges.map(([a,b]) => a === b ? a : a + '–' + b).join(', ');
}

export function groupName(group) {
  if (group.kind !== 'unknown') return group.label || 'Document';
  return group.description?.title || (group.description?.legibility === 'unreadable' ? 'Text unclear' : 'Unrecognized document');
}

// The text-only guard runs before the original image sizes are available.
// Reconcile its provisional split only with evidence from this same scan.
export function reconcilePageReview(analysis, result) {
  const flag=analysis?.packetReviewV110338, type=analysis?.typeEvidenceV110334;
  if (!flag?.layoutOnly || !type?.mixedDocuments || type.reason!==flag.reason || type.attachmentReview?.required ||
      type.pageTypes?.some(p=>p.conflicting) || result?.documents?.length!==1 || !(result.pageCount>1)) return analysis;
  const [group]=result.documents, ids=group.pageIds;
  if (group.boundaryReview || group.identityStatus==='conflicting' || ids.length!==result.pageCount ||
      result.pageIdentities?.length!==ids.length || result.pageIdentities.some((p,i)=>p.pageId!==ids[i] ||
        p.kind!==group.kind || p.status==='conflicting')) return analysis;

  const bill=group.fields.bolNumber;
  const sameBill=group.kind==='bol' && !group.boundaryConfirmed && bill?.status==='supported' &&
    bill.value===group.reference && result.pageIdentities.every(p=>
      p.references.bol.length===1 && p.references.bol[0]===bill.value &&
      bill.candidates.some(c=>c.value===bill.value && new Set(c.evidence.filter(e=>
        e.pageId===p.pageId && e.sourceImageId && e.supportMethod==='vics_column' && !e.matchIssue
      ).map(e=>e.sourceImageId)).size>=2));
  const boundaries=result.packetBoundaries;
  const joinedReceipt=group.kind==='fuel_receipt' && group.boundaryConfirmed && boundaries?.confirmed &&
    boundaries.origin==='human' && boundaries.startPageIds.length===1 && boundaries.startPageIds[0]===ids[0] &&
    group.fields.total?.status==='supported' && !Object.values(group.fields).some(f=>f.issues?.includes('conflicting_reads'));
  if (!sameBill && !joinedReceipt) return analysis;

  // Never revive legacy fields, load matches or automatic filing permission.
  return {...analysis,needsReview:true,routing:{...analysis.routing,autoFile:false},
    typeEvidenceV110334:{...type,mixedDocuments:false,requiresTypeReview:true,reason:'Check the document type and details before saving.'},
    packetReviewV110338:{...flag,separateFields:false,layoutOnly:false},
    evidenceReviewV11036:{...analysis.evidenceReviewV11036,issues:(analysis.evidenceReviewV11036?.issues||[]).filter(s=>s!==flag.reason)}};
}

export function packetReviewReason(result, analysis) {
  const groups = result?.documents || [];
  const mixed = groups.filter(g => g.role !== 'supporting').length > 1 || analysis?.typeEvidenceV110334?.mixedDocuments;
  if (mixed) return 'This original contains separate documents.';
  if (groups.some(g => g.boundaryReview)) return 'Check which pages belong together.';
  if (!result && Number(analysis?.pageCount || analysis?.pageReadingV110328?.total || 0) > 1) return 'The page grouping has not been checked.';
  return '';
}

export function suggestedName(reading) {
  const groups = readerGroups(reading);
  if (groups.length > 1 && groups.filter(g => g.role !== 'supporting').length > 1) return 'Document packet';
  const group = groups.find(g => g.role !== 'supporting') || groups[0];
  return group?.kind === 'unknown' ? group.description?.title || '' : '';
}

export function savedReading(record) {
  return record?.extracted?.readerReviewV110345 || record?.readerReviewV110345 || null;
}

export function searchableReading(record) {
  const words = [record?.title, record?.fileName, record?.original_file_name];
  for (const group of readerGroups(savedReading(record))) {
    words.push(group.label, group.description?.title, group.description?.issuer, group.description?.date, group.description?.excerpt);
  }
  const projection = savedReading(record)?.readerAnalysisV1 || record?.extracted?.readerAnalysisV1;
  for (const group of projection?.groups || []) {
    for (const field of Object.values(group.fields || {})) {
      if (field?.kind === 'identifier' && fieldHasSource(field,group)) words.push(field.value);
    }
  }
  return words.filter(Boolean).join(' ');
}

export function sourceDisplayName(record) {
  const suggestion = suggestedName(savedReading(record));
  if (!suggestion) return '';
  const old = String(record?.title || record?.extracted?.title || '').trim();
  return old && (record?.readerNameEdited || (old !== record?.fileName && old !== record?.original_file_name && !/^(other(?: document)?|unknown(?: document)?|document)$/i.test(old))) ? old : suggestion;
}

export function unclassifiedReason(result, chosen) {
  if (chosen) return '';
  if (!result) return 'The source reading is still unavailable.';
  const groups = result.documents || [];
  if (groups.length !== 1 || groups[0].kind !== 'unknown') return '';
  return groups[0].description?.legibility === 'unreadable'
    ? 'The page text could not be verified.'
    : 'The document type needs your review.';
}

export function retainedReaderName(previous) {
  if (!previous?.title) return '';
  const extracted = previous.extracted || {};
  const edited = previous.readerNameEdited || extracted.readerCustomName ||
    extracted.title && previous.title !== extracted.title;
  return edited ? previous.title : '';
}


function fieldHasSource(field, group) {
  if (!field || !['supported','confirmed'].includes(field.status) || field.value == null || field.value === '') return false;
  const scoped = ref => Boolean(ref && group.pageIds?.includes(ref.pageId));
  if (field.status === 'confirmed' && (scoped(field.confirmation?.evidence) || scoped(field.confirmation?.sourcePage))) return true;
  // Each matching observation carries its own extraction issue and confidence.
  // A weaker layout pass may share a value with a clear printed line.
  return (field.candidates || []).some(c => c.value === field.value && c.evidence?.some(ref =>
    scoped(ref) && Boolean(ref.quote) && !ref.matchIssue && (ref.recognizerConfidence == null || ref.recognizerConfidence >= .8)
  ));
}

const receiptTypes = new Set(PROFILES.filter(profile =>
  profile.family === 'expense' || profile.fields?.total?.receiptAmountRow || profile.id === 'unloading_receipt'
).flatMap(profile => [profile.id, profile.filingType].filter(Boolean)));

export function receiptRequiresTotal(type, bucket) {
  return receiptTypes.has(type) && (bucket === undefined || ['fuel','maintenance','expenses'].includes(bucket));
}

export function verifiedReceiptTotal(projection) {
  const groups = projection?.groups || [];
  if (projection?.mixed || groups.length !== 1) return null;
  const group = groups[0], field = group.fields?.total;
  if (!receiptRequiresTotal(group.kind) || field?.kind !== 'amount' || !fieldHasSource(field,group)) return null;
  const amount = String(field.value).trim();
  return /^\d+(?:\.\d{1,2})?$/.test(amount) && Number.isFinite(Number(amount)) ? amount : null;
}
