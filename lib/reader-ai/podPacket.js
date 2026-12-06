import {confirmReviewedKind} from './confirm.js';
import {confirmPageField} from '../../packages/smart-reader-core/src/recovery.js';
import {bolCopy} from '../../packages/smart-reader-core/src/bolCopy.js';

const original=(result,page)=>result.documentId+':'+page.id+':original';
const validDate=date=>/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;

// A shipper may provide several separately numbered receipts for one load.
// Retain all page boundaries. No inference about the broker load or its stops.
export function receiptPages(result,analysis={},sources){
  if(result?.engine!=='owned-smart-reader'||result.pageCount<2||result.pages?.length!==result.pageCount||
    result.documents?.length!==result.pageCount||result.unreadablePageIds?.length||result.continuityWarning||
    analysis.pageReadingV110328?.unreadablePages?.length||analysis.scanMeta?.folderOriginalOnly||
    analysis.aiClassification?.pages?.some(p=>p.result?.mixed||p.result?.kind&&!['bol','pod','unknown'].includes(p.result.kind)))return null;
  const seen=new Set(),rows=[];
  for(const [index,page] of result.pages.entries()){
    const group=result.documents[index],sourceImageId=original(result,page);
    if(!group||!['bol','pod'].includes(group.kind)||group.role==='supporting'||group.identityStatus==='conflicting'||
      group.boundaryReview||group.pageIds.length!==1||group.pageIds[0]!==page.id||
      !page.observations.some(o=>o.sourceImageId===sourceImageId)||sources&&!sources[sourceImageId])return null;
    const number=group.fields.shipperNumber;
    if(!number?.value||number.status!=='supported'||seen.has(number.value)||
       !(group.deliveryReview?.reason==='receiver_print'||group.typeCorrection?.delivery==='receiver_signed'))return null;
    seen.add(number.value);
    rows.push({page,group,sourceImageId,number:number.value});
  }
  return rows;
}

export function confirmPodPacket(result,{documentId,expectedRevision,deliveryDate,userConfirmed,analysis,sources}){
  const rows=receiptPages(result,analysis,sources);
  if(userConfirmed!==true||!sources||!rows||documentId!==result.documentId||expectedRevision!==result.reviewRevision)
    throw Error('Recheck the original pages before confirming.');
  if(!validDate(deliveryDate))throw Error('Enter the delivery date shown on the signed pages.');
  let next=result;
  for(const {group,page,number,sourceImageId} of rows){
    const copy=bolCopy(page);
    if(!copy?.receiverReview||copy.shipperNumber!==number||group.typeCorrection?.origin==='human'&&group.kind!=='pod'||
       group.fields.deliveryDate?.status==='confirmed'&&group.fields.deliveryDate.value!==deliveryDate)
      throw Error('Check each page separately. The readings disagree.');
    const request={documentId,groupId:group.id,pageId:page.id,sourceImageId,userConfirmed,kind:'pod'};
    next=confirmReviewedKind(next,{...request,expectedRevision:next.reviewRevision});
    next=confirmPageField(next,{...request,field:'deliveryDate',rawValue:deliveryDate,expectedRevision:next.reviewRevision});
    const changed=next.documents.find(g=>g.id===group.id);
    changed.typeCorrection.delivery='receiver_signed';
    delete changed.deliveryReview;
  }
  next.podPacket={documentId,revision:next.reviewRevision,origin:'human',confirmed:true,deliveryDate,
    pages:rows.map(({page,sourceImageId,number})=>({pageId:page.id,sourceImageId,shipperNumber:number}))};
  return next;
}

export function checkedPodPacket(result,analysis){
  const proof=result?.podPacket;
  if(proof?.origin!=='human'||proof.confirmed!==true||proof.documentId!==result.documentId||
    proof.revision!==result.reviewRevision||!validDate(proof.deliveryDate))return null;
  const rows=receiptPages(result,analysis);
  if(!rows||proof.pages?.length!==rows.length)return null;
  for(const [i,{page,group,number,sourceImageId}] of rows.entries()){
    const copy=bolCopy(page);
    if(!copy?.receiverReview||copy.shipperNumber!==number)return null;
    const saved=proof.pages[i],choice=group.typeCorrection,field=group.fields.deliveryDate;
    const confirmed=c=>c?.origin==='human'&&c.confirmed===true&&c.sourcePage?.pageId===page.id&&
      c.sourcePage?.pageNumber===page.number&&c.sourcePage?.sourceImageId===sourceImageId;
    if(saved?.pageId!==page.id||saved.sourceImageId!==sourceImageId||saved.shipperNumber!==number||
       group.kind!=='pod'||choice?.kind!=='pod'||choice.delivery!=='receiver_signed'||!confirmed(choice)||
       field?.status!=='confirmed'||field.value!==proof.deliveryDate||!confirmed(field.correction)||
       field.correction.groupId!==group.id||field.correction.documentId!==result.documentId||
       field.correction.field!=='deliveryDate'||field.correction.value!==proof.deliveryDate)return null;
  }
  return proof;
}

export function packetLoadReady(result,analysis,load,candidates,assignment){
  if(!checkedPodPacket(result,analysis)||assignment!=='driver_selected'||!load?.loadNo||!load.id||
    load.shipmentFiling||load.shipmentAmbiguous||load.brokerIdentityConflict)return false;
  const matches=candidates.filter(c=>c.loadNo===load.loadNo);
  if(matches.length!==1||matches[0].id!==load.id||matches[0].brokerIdentityConflict||matches[0].shipmentAmbiguous||matches[0].shipmentFiling)return false;
  const norm=s=>String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const ids=new Set([load.loadNo,...(matches[0].aliases||[]).filter(a=>a.kind==='load_number'&&a.source!=='load_info').map(a=>a.value)].map(norm).filter(Boolean));
  return result.documents.every(g=>{
    const field=g.fields.loadNumber;
    return field?.status!=='needs_review'&&(!field?.value||ids.has(norm(field.value)));
  });
}
