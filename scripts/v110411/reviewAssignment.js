import {scanWithSourceFields} from '../../../../packages/smart-reader-core/src/scanFields.js';
import {matchScanDocumentToLoadV11037,initialScanLoadV11037} from './scanLoadAssignmentV11037.js';

// Source reading finishes after the first filing form. Re-evaluate only its
// suggestion; an explicit folder choice (including Choose later) is durable.
export function reviewAssignment({analysis,review,typeId,state,businessStore,loadNo='',assignment='unassigned'}){
  if(review?.analysis!==analysis)return null;
  const source=scanWithSourceFields(analysis,review,typeId);
  if(source===analysis)return null; // No applicable source update: retain the initial filing decision.
  const result={...source,type:{...source.type,id:typeId}};
  const match=matchScanDocumentToLoadV11037({state,businessStore,typeId,fields:result.fields||{},analysis:{...result,text:[result.text||result.rawText||'',...Object.values(source.fields?.readerSourceFieldsV110393?.fields||{}).flatMap(field=>(field.evidence||[]).map(ref=>ref.quote))].join('\n')}});
  const manual=assignment.startsWith('driver_');
  const bolField=review.result?.documents?.length===1&&review.result.documents[0].fields?.bolNumber;
  const disputed=['bol','pod'].includes(typeId)&&bolField?.status==='needs_review'&&
    new Set(bolField.candidates?.map(c=>c.value).filter(Boolean)).size>1;
  const attachmentReview=disputed||Boolean(result.typeEvidenceV110334?.attachmentReview?.required);
  const selected=manual?loadNo:attachmentReview?'':initialScanLoadV11037(result,match);
  const safeMatch=attachmentReview?{...match,automatic:false,requiresConfirmation:true,reason:disputed?'Check the BOL number before selecting a load.':result.typeEvidenceV110334?.reason||'Check the attached pages before choosing a load folder.'}:match;
  return {match:safeMatch,loadNo:selected,assignment:manual?assignment:selected?(match.source||'document_reference'):'unassigned',
    documentDate:typeId==='pod'&&review.result?.documents?.[0]?.typeCorrection?.delivery==='receiver_signed'
      ? source.fields?.deliveryDate||'' : (typeId==='pod'&&source.fields?.deliveryDate)||source.fields?.documentDate||source.fields?.date||'',

    stopSequence:selected===match.loadNo?Number(match.stopSequence||0):0};
}
