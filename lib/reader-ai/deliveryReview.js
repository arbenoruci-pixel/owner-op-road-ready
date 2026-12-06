import {confirmPageField} from '../../packages/smart-reader-core/src/recovery.js';
import {confirmReviewedKind} from './confirm.js';

// The original is shown beside the decision. Only an explicit action on the
// current page can resolve a disputed acknowledgement. Never infer a signer.
export function deliveryChoice(result,group){
  if(!group||!['bol','pod'].includes(group.kind)||group.typeCorrection?.origin==='human'||
    result.documents.length!==1||result.pages.length!==1||result.pageCount!==1||
    group.pageIds.length!==1||group.boundaryReview||result.automaticReading?.ready)return false;
  const issues=result.automaticReading?.issues||[];
  return !issues.includes('mixed_documents')&&Boolean(group.deliveryReview||
    issues.some(i=>['delivery_acknowledgement_uncertain','receiver_acknowledgement_missing','delivery_type_conflict'].includes(i)));
}

export function confirmDeliveryChoice(result,request){
  const group=result.documents.find(g=>g.id===request.groupId);
  if(!deliveryChoice(result,group)||!['bol','pod'].includes(request.kind)||
    request.sourceImageId!==result.documentId+':'+request.pageId+':original')throw new Error('Check the current original first.');
  let next=confirmReviewedKind(result,request);
  if(request.kind==='pod'&&request.deliveryDate){
    next=confirmPageField(next,{...request,field:'deliveryDate',rawValue:request.deliveryDate,expectedRevision:next.reviewRevision});
  }
  const updated=next.documents.find(g=>g.id===request.groupId);
  updated.typeCorrection.delivery=request.kind==='pod'?'receiver_signed':'pickup_only';
  delete updated.deliveryReview;
  // Machine diagnostics remain available. A human choice is not an automatic filing.
  if(next.automaticReading){
    next.automaticReading.ready=false;
    next.automaticReading.message=request.kind==='pod'?'Signed POD confirmed.':'Bill of lading confirmed.';
  }
  return next;
}
