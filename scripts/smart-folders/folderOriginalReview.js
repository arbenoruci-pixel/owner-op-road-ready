import {kindOf, loadOf, reviewedEvidenceComponents} from './evidenceCoreV110413.js';
import {pendingFolderScan} from './smartFolders.js';

export function completeFolderOriginalReview(current, reviewed, store) {
  const pending = pendingFolderScan(current);
  if (!pending) return reviewed;
  const loadNo = loadOf(reviewed);
  if (!loadNo || pending.folderId !== 'load:' + loadNo) {
    throw Error('Confirm the broker load number printed on the original. It must match this load folder.');
  }
  const binding = current.folderScanFiling || current.extracted?.folderScanFiling;
  if (binding?.folderLoadId) {
    const matches = (store.loads || []).filter(load =>
      loadOf(load) === loadNo && !load.deleted && !load.deletedAt && !/^(deleted|removed|superseded)$/i.test(load.status || ''));
    if (matches.length !== 1 || matches[0].id !== binding.folderLoadId) {
      throw Error('This load folder changed. Reopen it before confirming the original.');
    }
  }
  const kind = kindOf(reviewed);
  const review = reviewed.extracted?.evidenceFactsV1;
  const signature = review?.receiverAcknowledgement;
  if (kind === 'pod' && !(signature?.confirmed === true && signature.version === 1 &&
      signature.method === 'explicit_receiver_signature_check' && signature.sourceSha256 === reviewed.sha256 &&
      signature.reviewedAt === review.reviewedAt)) {
    throw Error('Open the original and confirm the receiver signature or received stamp.');
  }
  if (review?.source !== 'driver_review' || !reviewedEvidenceComponents(reviewed, [kind], loadNo, store).length) {
    throw Error('Check the document type and complete the source details before confirming this original.');
  }
  const next = {...reviewed, status:'verified', reviewStatus:'verified', extracted:{...reviewed.extracted}};
  if ('review_status' in next) next.review_status = 'verified';
  delete next.folderScanReview;
  delete next.extracted.folderScanReview;
  return next;
}
