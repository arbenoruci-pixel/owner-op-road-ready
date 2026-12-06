import {resolveEvidence} from '../../packages/smart-reader-core/src/input.js';
import {confirmField} from '../../packages/smart-reader-core/src/review.js';

export function disputedBol(group){
  const field=group?.fields?.bolNumber;
  return ['bol','pod'].includes(group?.kind)&&field?.status==='needs_review'&&
    new Set(field.candidates?.map(c=>c.value).filter(Boolean)).size>1;
}

// Offer only exact, page-bound alternatives. Frequency is a display hint,
// never a vote to pick one of two identifiers.
export function bolChoices(result,group){
  const field=group?.fields?.bolNumber;
  if(!disputedBol(group)||group.boundaryReview||group.pageIds.length!==1||
    result.documents.length!==1||result.pages.length!==1||result.pageCount!==1||
    result.automaticReading?.issues?.includes('mixed_documents'))return [];
  const choices=new Map();
  for(const c of field.candidates){
    if(!c.value||!/[0-9]/.test(c.value)||c.value.length>40)continue;
    for(const ref of c.evidence){
      if(ref.pageId!==group.pageIds[0]||!ref.sourceImageId||ref.quote!==c.value)continue;
      try{
        const {observation}=resolveEvidence(result,ref);
        if(observation.sourceImageId!==ref.sourceImageId)continue;
      }catch{continue;}
      if(!choices.has(c.value))choices.set(c.value,{value:c.value,evidence:ref,images:new Set()});
      const option=choices.get(c.value);
      if(ref.recognizerConfidence>option.evidence.recognizerConfidence)option.evidence=ref;
      option.images.add(ref.sourceImageId);
    }
  }
  return choices.size>=2&&choices.size<=4?[...choices.values()].sort((a,b)=>b.images.size-a.images.size):[];
}

export function confirmBolChoice(result,request){
  const group=result.documents.find(g=>g.id===request.groupId);
  const choice=bolChoices(result,group).find(c=>c.value===request.value);
  const page=result.pages[0];
  if(!choice||request.pageId!==page.id||request.sourceImageId!==result.documentId+':'+page.id+':original'||
    !page.observations.some(o=>o.sourceImageId===request.sourceImageId))throw Error('Check the original BOL number again.');
  const next=confirmField(result,{...request,field:'bolNumber',rawValue:choice.value,evidence:choice.evidence,
    expectedRawValues:group.fields.bolNumber.candidates.map(c=>c.rawValue)});
  const reviewed=next.documents.find(g=>g.id===group.id);
  reviewed.reference=choice.value;
  reviewed.fields.bolNumber.correction.sourcePage={pageId:page.id,pageNumber:page.number,sourceImageId:request.sourceImageId,boxScope:'page'};
  if(next.automaticReading)next.automaticReading.ready=false;
  return next;
}
