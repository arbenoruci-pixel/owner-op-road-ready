import {describeGroups} from './engine.js';
import {PROFILES} from './profiles.js';

function cutPages(pages,starts) {
  if(!Array.isArray(starts)||!starts.length||starts[0]!==pages[0]?.id)throw new Error('Include the first original page.');
  const membership=new Set(starts);
  const ordered=pages.map(page=>page.id).filter(id=>membership.has(id));
  if(ordered.length!==starts.length||ordered.some((id,index)=>id!==starts[index]))throw new Error('Choose each document start once, in original page order.');
  const parts=[];
  for(const page of pages){
    if(membership.has(page.id))parts.push([]);
    parts.at(-1).push(page.id);
  }
  return parts;
}

function manualGroup(id,pageIds,byPage) {
  const identities=pageIds.map(key=>byPage.get(key));
  const kinds=new Set(identities.map(identity=>identity.kind).filter(kind=>kind!=='unknown'));
  const conflict=identities.some(identity=>identity.status==='conflicting')||kinds.size>1;
  const kind=kinds.size===1&&!conflict?[...kinds][0]:'unknown';
  const referenceValues=new Set(identities.flatMap(identity=>identity.references[kind]||[]));
  // Confirming page boundaries never confirms a document's type or fields.
  return {id,pageIds,kind,role:PROFILES.find(profile=>profile.id===kind)?.role||'primary',
    reference:referenceValues.size===1?[...referenceValues][0]:null,
    identityStatus:conflict||referenceValues.size>1?'conflicting':kind==='unknown'?'unknown':'needs_review'};
}

export function confirmPacketBoundaries(result,{documentId,expectedRevision,startPageIds,userConfirmed}) {
  if(documentId!==result.documentId||userConfirmed!==true)throw new Error('Confirm the pages for this document.');
  if(expectedRevision!==result.reviewRevision)throw new Error('The reading changed. Check the latest page groups.');
  const parts=cutPages(result.pages,startPageIds);
  const key=ids=>JSON.stringify(ids), existing=new Map(result.documents.map(group=>[key(group.pageIds),group]));
  const scopes=new Set(parts.map(key));
  for(const group of result.documents){
    if(scopes.has(key(group.pageIds)))continue;
    const humanField=Object.values(group.fields||{}).some(field=>(field.status==='confirmed'||field.correction?.confirmed)&&field.correction?.origin!=='machine');
    if(humanField||group.typeCorrection?.confirmed&&group.typeCorrection.origin!=='machine')
      throw new Error('A document with confirmed fields or type must keep its reviewed pages.');
  }
  const byPage=new Map(result.pageIdentities.map(identity=>[identity.pageId,identity]));
  const used=new Set(result.documents.map(group=>group.id));
  let serial=1;
  const plans=parts.map(ids=>{
    const same=existing.get(key(ids));
    if(same)return same;
    while(used.has('document-'+serial))serial++;
    return manualGroup('document-'+serial++,ids,byPage);
  });
  const needsRebuild=plans.some(group=>!existing.has(key(group.pageIds)));
  const computed=needsRebuild?describeGroups(plans,result.pages,result.pageIdentities):[];
  const documents=plans.map((plan,index)=>({...(existing.get(key(plan.pageIds))||computed[index]),
    boundaryReview:false,boundaryConfirmed:true,canAutoFile:false,requiresReview:true}));
  const numbers=new Map(result.pages.map(page=>[page.id,page.number]));
  const packetBoundaries={confirmed:true,startPageIds:[...startPageIds],startPageNumbers:startPageIds.map(id=>numbers.get(id)),origin:'human'};
  const updated={...result,documents,packetBoundaries,reviewRevision:result.reviewRevision+1};
  if(needsRebuild) {
    const retainedIds=new Set(plans.filter(plan=>existing.has(key(plan.pageIds))).map(plan=>plan.id));
    updated.corrections=(result.corrections||[]).filter(correction=>retainedIds.has(correction.groupId));
    if(result.aiExtraction)updated.aiExtraction={status:'skipped',reason:'page_groups_changed',candidates:[]};
  }
  // Machine filing decisions belong only to the exact earlier review revision.
  delete updated.automaticReading;
  return updated;
}

// Callers compare rereads of the same immutable stored upload. Exact original
// page numbers are required; old projections without this marker stay untouched.
export function restorePacketBoundaries(result,previous) {
  const marker=previous?.packetBoundaries;
  if(!marker?.confirmed||marker.origin!=='human')return result;
  if(previous.pageCount!==result.pageCount)return {...result,continuityWarning:'Page count changed. Check the original page groups.'};
  const byNumber=new Map(result.pages.map(page=>[page.number,page.id]));
  try {
    const next=confirmPacketBoundaries(result,{documentId:result.documentId,expectedRevision:result.reviewRevision,
      userConfirmed:true,startPageIds:marker.startPageNumbers.map(number=>byNumber.get(number))});
    return next;
  }catch{
    return {...result,continuityWarning:'The saved page groups could not be matched. Check the original before saving.'};
  }
}
