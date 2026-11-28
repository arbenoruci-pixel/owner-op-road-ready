import {
  day, evidenceLoadResolver, hasReviewedEvidence, isReviewed, kindOf, list, loadOf,
  reviewedEvidenceComponents, text, uniqueDocuments,
} from './evidenceCoreV110413.js';
import { deliveryStopCoverage } from './linkageConsistencyV1.js';
import { acceptedPhotoProof } from './acceptedProof.js';
import { serviceStage } from './loadPresentationV110417.js';

const completed = value => /^(delivered|completed|complete|done)$/i.test(text(value));
const sequenceOf = stop => Number(stop.deliverySequence || stop.stopSequence || stop.sequence || 0);
const receiverStops = row => list(row?.stops).filter(stop =>
  /^(delivery|drop|dropoff)$/i.test(stop.type || stop.kind) && stop.role !== 'trailer_return');
const stopId = stop => text(stop.id || stop.stopId);
const positionalId = id => /^(?:delivery|drop|dropoff|stop)[_-]\d+$/i.test(text(id));

function acceptedOriginal(doc) {
  const statuses = [doc.status, doc.reviewStatus, doc.review_status];
  if (doc.folderScanReview || doc.extracted?.folderScanReview) return false;
  if (doc.deletedAt || doc.archivedAt || doc.sourceCopyConflictV110419 ||
      statuses.some(v => /reject|pending|needs.review|draft|invalid|delete|dismiss|supersed|archiv|cancel/i.test(text(v)))) return false;
  if (doc.extracted?.evidenceFactsV1) return isReviewed(doc);
  return statuses.some(v => /^(verified|confirmed|approved|accepted)$/i.test(text(v))) ||
    doc.userConfirmed === true || doc.extracted?.userConfirmed === true;
}

function signed(doc) {
  return doc.podSigned !== false && doc.extracted?.podSigned !== false &&
    (doc.podSigned === true || doc.extracted?.podSigned === true);
}

function directProof(doc) {
  if (!['pod','bol'].includes(kindOf(doc)) || !signed(doc)) return [];
  return [{ fields:{
    stopId: doc.stopId || doc.extracted?.stopId || doc.metadata?.stopId,
    stopSequence: doc.stopSequence || doc.stop_sequence || doc.extracted?.stopSequence || doc.metadata?.stopSequence,
  } }];
}

function sameStop(a, b) {
  return stopId(a) && stopId(b) ? stopId(a) === stopId(b) :
    sequenceOf(a) > 0 && sequenceOf(a) === sequenceOf(b);
}

function stopDone(stop, row) {
  const status = text(stop.status || stop.stopStatus);
  if (status) return completed(status);
  const seq = sequenceOf(stop);
  const done = list(row.completedStopIds).map(String);
  return stop.completed === true || Boolean(stop.completedAt) || (stopId(stop) && !positionalId(stopId(stop)) && done.includes(stopId(stop))) ||
    seq > 0 && (done.includes(String(seq)) || row.manualDone?.['complete_stop_' + seq] === true);
}

export function invoiceEvidence(load, originals, businessStore = {}, guides = []) {
  const resolve = evidenceLoadResolver(businessStore);
  const ref = resolve(load.loadNo || load.orderNo);
  const docs = uniqueDocuments(originals, resolve).filter(doc => {
    const filing = doc.folderScanFiling || doc.extracted?.folderScanFiling;
    return ref && resolve(loadOf(doc)) === ref && (!filing?.folderLoadId || filing.folderLoadId === load.id)
      && acceptedOriginal(doc);
  });
  const reviewed = (doc, kinds) => hasReviewedEvidence(doc, kinds, ref, businessStore);
  const matchingGuides = guides.filter(g => resolve(g.loadNo || g.orderNo) === ref &&
    !g.identityReviewV110326 && !/^(deleted|superseded|cancelled|canceled)$/.test(text(g.status)));
  const guide = matchingGuides.length === 1 ? matchingGuides[0] : null;
  const storedStops = receiverStops(load);
  const guideStops = receiverStops(guide);
  const stops = storedStops.length ? storedStops : guideStops;
  const compatible = matchingGuides.length <= 1 && (!storedStops.length || !guideStops.length ||
    storedStops.length === guideStops.length && storedStops.every(s => guideStops.filter(g => sameStop(s,g)).length === 1));
  const proofGroups = new Map();
  for (const doc of docs) {
    const parts = reviewedEvidenceComponents(doc, ['pod','delivery_evidence'], ref, businessStore);
    const proof = parts.length ? parts : doc.extracted?.evidenceFactsV1 ? [] : directProof(doc);
    const file = doc.sha256 || doc.content_hash || doc.client_document_id || doc.local_id || doc.id;
    if (!proofGroups.has(file)) proofGroups.set(file,[]);
    proofGroups.get(file).push(proof);
  }
  const sources = [...proofGroups.values()].flatMap(copies => {
    // Differing receiver assignments on copies of the same original need review.
    // A single reviewed packet may legitimately identify several distinct receiver pages.
    const assignments = copies.map(parts => JSON.stringify(parts.map(p=>text(p.fields?.stopId || p.fields?.stopSequence)).sort()));
    return new Set(assignments).size===1 ? copies[0] : [];
  });
  const freight = { ...load, stops: stops.map(s => ({...s, stopSequence:sequenceOf(s)})) };
  // A sequence can identify a different receiver after insertion or reordering.
  // Multiple deliveries require a stable receiver match in the reviewed proof.
  const matchesReceiver = part => {
    const {stopId:id,stopSequence:seq} = part.fields || {};
    if (id && positionalId(id) && stops.length>1) return false;
    if (id) return stops.filter(s=>stopId(s)===text(id)).length === 1;
    if (stops.length > 1) return false;
    return !seq || !stops.length || sequenceOf(stops[0])===Number(seq);
  };
  const proofs = sources.filter(matchesReceiver);
  const coverage = deliveryStopCoverage(freight, proofs);
  const hasAlternative = kind => Boolean(acceptedPhotoProof({source:load, documents:docs},kind));
  const stage = serviceStage(load);
  const priorService = ['invoice_ready','invoiced','submitted','paid'].includes(stage) && completed(load.operationalStatus);
  const ordinaryDelivery = completed(stage) || priorService || Boolean(day(load.actualDeliveryDate || load.completedDate ||
    load.deliveredDate || load.deliveredAt || load.completedAt));
  const byStop = stops.every(stop => {
    if (stopDone(stop, storedStops.length ? load : guide)) return true;
    if (text(stop.status || stop.stopStatus) || !guide) return false;
    const matched = guideStops.find(g => sameStop(stop,g));
    return Boolean(matched && stopDone(matched,guide));
  });
  const explicitStops = stops.some(s => s.status || s.stopStatus || s.completed !== undefined) ||
    guide && (Array.isArray(guide.completedStopIds) || Object.keys(guide.manualDone || {}).some(k => k.startsWith('complete_stop_'))) ||
    Array.isArray(load.completedStopIds);
  const excluded = /^(cancelled|canceled|deleted|removed|superseded)$/.test(stage);
  const delivered = compatible && !excluded && (coverage.required ?
    stops.length > 1 && byStop :
    (explicitStops && stops.length ? byStop : ordinaryDelivery));
  const hasRate = docs.some(d => reviewed(d,['rate_confirmation','tonu']) ||
    !d.extracted?.evidenceFactsV1 && ['rate_confirmation','tonu'].includes(kindOf(d)));
  const hasBol = docs.some(d => reviewed(d,['bol','pod']) || !d.extracted?.evidenceFactsV1 && kindOf(d) === 'bol') || hasAlternative('bol');
  const hasPod = compatible && (coverage.required ? coverage.complete : proofs.length > 0 || hasAlternative('pod'));
  return { docs, delivered, hasRate, hasBol, hasPod, tonu:stage === 'tonu', stopProof:coverage };
}
