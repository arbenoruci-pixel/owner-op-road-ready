// Compare explicitly assigned, confirmed RoadReady documents on this device.
const clean = value => typeof value === 'string' ? value.trim() : '';
const norm = value => clean(value).toUpperCase();
const list = value => Array.isArray(value) ? value : [];
const kinds = ['bol', 'pod', 'rate_confirmation'];

function observedValue(group, field) {
  const onPage = ref => ref?.pageId && list(group.pageIds).includes(ref.pageId);
  if (field?.status === 'supported' && list(field.candidates).some(candidate =>
    candidate?.value === field.value && list(candidate.evidence).some(onPage))) return clean(field.value);
  const proof = field?.confirmation;
  if (field?.status === 'confirmed' && (!proof?.origin || proof.origin === 'human') &&
      (onPage(proof?.sourcePage) || onPage(proof?.evidence))) return clean(field.value);
  return '';
}

function explicitLoad(load, assignment, group) {
  return assignment === 'driver_selected' && clean(load?.loadNo) && clean(load.broker) &&
    !load.shipmentFiling && !load.referenceOnly && !load.ambiguous &&
    kinds.includes(group?.kind) && !group.boundaryReview;
}

function check(group, key, expected) {
  const observed = observedValue(group, group.fields?.[key]);
  const status = !observed ? 'missing' : norm(observed) === norm(expected) ? 'match' : 'different';
  return {key, status, expected};
}

// Field confirmation is distinct from filing a document as verified. Human
// confirmations in readerAnalysisV1 carry a page or quote. Machine corrections
// have an explicit origin and must not be recycled as human feedback.
const labels = {bolNumber:['BOL number'], poNumber:['PO number'], loadNumber:['Load number','Load / PRO number']};
function confirmedIdentifier(snapshot, group, key) {
  const field = group.fields?.[key];
  if (field?.status !== 'confirmed' || field.kind !== 'identifier' || !labels[key].includes(field.label)) return '';
  const value = observedValue(group, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{1,38}[A-Za-z0-9]$/.test(value) || !/\d/.test(value) ||
      /^0+$/.test(value)) return '';
  const {sourcePage, evidence} = field.confirmation;
  const page = list(snapshot.pages).find(p => p?.id === (sourcePage || evidence).pageId);
  if (!page || (sourcePage && (!sourcePage.sourceImageId || !list(page.sourceImageIds).includes(sourcePage.sourceImageId)))) return '';
  // A typed correction alone is insufficient for another document. Require
  // the same field's exact reading on the confirmed original page.
  const supported = list(field.candidates).some(candidate => !candidate?.issue && candidate?.value === value &&
    list(candidate.evidence).some(ref => ref?.pageId === page.id && ref.quote === value && ref.observationId && ref.lineId &&
      ref.end - ref.start === value.length && ref.start >= 0 && (!evidence ||
        (ref.observationId === evidence.observationId && ref.lineId === evidence.lineId && ref.pageId === evidence.pageId &&
          ref.start === evidence.start && ref.end === evidence.end && ref.quote === evidence.quote))));
  return supported ? value : '';
}

// The local store is bound to auditAccountId() at account sync. Pair that
// marker with the active deviceSessionStatus(), never with another app's token.
export function compareConfirmedLoadContext({accountId, device, documents, selectedLoad, assignment,
  group, currentId = '', currentDocumentId = '', stopSequence = 0} = {}) {
  if (!clean(accountId) || !device?.active || device.receive || device.uid !== accountId ||
      !explicitLoad(selectedLoad, assignment, group) || !clean(selectedLoad.id)) return null;
  const loadNo = clean(selectedLoad.loadNo), broker = clean(selectedLoad.broker);
  const multi = list(selectedLoad.stops).filter(stop => stop?.type === 'delivery').length > 1;
  const documentKinds = new Set(), values = new Map();
  for (const doc of list(documents)) {
    if (!doc?.id || (currentId && [doc.id,doc.localDocumentId,doc.clientDocumentId,doc.serverDocumentId].includes(currentId)) ||
        doc.type === group.kind || !kinds.includes(doc.type) ||
        doc.deleted || doc.deletedAt || doc.deleted_at || doc.archivedAt || doc.evidenceOnlyV110413 || doc.shipmentReference ||
        doc.status !== 'verified' || doc.reviewStatus !== 'verified' ||
        doc.canonicalLoadId !== selectedLoad.id || norm(doc.canonicalLoadNo) !== norm(loadNo) ||
        norm(doc.broker) !== norm(broker)) continue;
    const snapshot = doc.extracted?.readerAnalysisV1;
    const prior = snapshot?.groups?.[0];
    if (snapshot?.version !== 1 || (currentDocumentId && snapshot.documentId === currentDocumentId) ||
        snapshot.mixed !== false || list(snapshot.groups).length !== 1 ||
        prior?.kind !== doc.type || prior.boundaryReview || snapshot.selection?.type !== doc.type ||
        snapshot.selection.assignment !== 'driver_selected' || norm(snapshot.selection.loadNo) !== norm(loadNo) ||
        doc.extracted.loadAssignmentStatusV11037 !== 'driver_selected') continue;
    const shippingPair = doc.type !== 'rate_confirmation' && group.kind !== 'rate_confirmation';
    if (shippingPair && multi && !(stopSequence > 0 && doc.stopSequence === stopSequence)) continue;
    const ref = confirmedIdentifier(snapshot, prior, 'loadNumber');
    if (ref && norm(ref) !== norm(loadNo)) continue;
    for (const key of shippingPair ? ['bolNumber', 'poNumber'] : ['loadNumber']) {
      const value = confirmedIdentifier(snapshot, prior, key);
      if (!value || !group.fields?.[key]) continue;
      if (values.has(key) && norm(values.get(key)) !== norm(value)) return null;
      values.set(key, value);
      documentKinds.add(doc.type);
    }
  }
  if (!values.size) return null;
  const checks = [...values].map(([key, value]) => check(group, key, value));
  return {loadNo, broker, documentKinds:[...documentKinds], checks};
}
