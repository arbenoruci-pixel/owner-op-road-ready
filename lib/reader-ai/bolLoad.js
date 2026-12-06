import {resolveEvidence} from '../../packages/smart-reader-core/src/input.js';

const key=value=>String(value??'').trim().toUpperCase();
const rows=value=>Array.isArray(value)?value:[];
const visible=c=>c&&!c.deleted&&!c.deletedAt&&!/^(?:removed|deleted|superseded|cancelled|canceled|void)$/i.test(c.status||'');
const number=c=>key(c.canonicalLoadNo||c.loadNo||c.load_no);
const typed=a=>['bol','bol_number'].includes(a?.kind)&&!['load_info','live_duty_event'].includes(a.source);
const bolValues=c=>[c.bolNumber,c.bolNo,c.billOfLadingNo,c.bol,...rows(c.aliases).filter(typed).map(a=>a.value),
  ...rows(c.references).filter(typed).map(a=>a.value)];
const stopHas=(stop,id)=>visible(stop)&&bolValues(stop).some(v=>key(v)===id);
const sameBol=(record,id)=>bolValues(record).some(v=>key(v)===id)||rows(record.stops).some(s=>stopHas(s,id));

function sourceNumber(result,group){
  const field=group.fields?.bolNumber,id=key(field?.value),page=result.pages?.[0];
  if(!page||page.id!==group.pageIds?.[0]||field?.issues?.length||!/^([A-Z0-9][A-Z0-9._/-]{3,39})$/.test(id)||
    !/\d/.test(id)||/^(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d\d-\d\d)$/.test(id))return '';
  const evidence=ref=>{
    if(!ref||ref.pageId!==page.id||key(ref.quote)!==id)return false;
    try{return resolveEvidence(result,ref).observation.sourceImageId===ref.sourceImageId;}catch{return false;}
  };
  const c=field.correction;
  if(field.status==='supported')return rows(field.candidates).some(v=>key(v.value)===id&&rows(v.evidence).some(evidence))?id:'';
  if(field.status!=='confirmed'||!c?.confirmed||c.field!=='bolNumber'||c.documentId!==result.documentId||
      c.groupId!==group.id||key(c.value)!==id||key(c.rawValue)!==id)return '';
  const original=result.documentId+':'+page.id+':original',src=c.sourcePage;
  const onPage=src?.pageId===page.id&&src.pageNumber===page.number&&src.sourceImageId===original&&
    page.observations.some(o=>o.sourceImageId===original);
  if(c.origin==='human')return (c.evidence?evidence(c.evidence):onPage)?id:'';
  const p=result.automaticReading;
  if(c.origin!=='machine'||!onPage||p?.origin!=='machine'||p.passes!==2||p.documentId!==result.documentId||
    p.groupId!==group.id||p.pageId!==page.id||p.sourceImageId!==original||src.imageHash!==p.imageHash||
    src.originalHash!==p.originalHash||!p.imageHash||!p.originalHash||rows(c.visualQuotes).length!==2||
    p.unresolved?.includes('bolNumber')||rows(field.candidates).some(v=>v.value&&key(v.value)!==id))return '';
  return c.visualQuotes.every(q=>typeof q==='string'&&key(q).split(/[^A-Z0-9._/-]+/).includes(id))?id:'';
}

// A suggestion only. Do not manufacture a load from a printed BOL, infer a
// delivery stop from its sequence alone, or promote another type of reference.
export function bolLoadMatch(result,candidates=[],{businessStore={},analysis,assignment='',loadNo=''}={}){
  const group=result?.documents?.[0];
  if(!['pod','bol'].includes(group?.kind))return null;
  const options=rows(candidates).filter(c=>visible(c)&&number(c));
  const none=reason=>({matched:false,automatic:false,requiresConfirmation:true,source:'unassigned',
    loadNo:'',canonicalLoadId:'',broker:'',stop:null,stopSequence:0,candidates,reason});
  if(assignment.startsWith('driver_')){
    const selected=options.find(c=>key(c.loadNo)===key(loadNo));
    return {...none('Driver selection kept.'),source:assignment,matched:!!selected,loadNo:selected?.loadNo||'',
      canonicalLoadId:selected?.id||'',broker:selected?.broker||''};
  }
  if(result.documents.length!==1||result.pageCount!==1||result.pages?.length!==1||group.pageIds?.length!==1||
    group.boundaryReview||result.automaticReading?.issues?.includes('mixed_documents')||
    analysis?.typeEvidenceV110334?.mixedDocuments||analysis?.typeEvidenceV110334?.attachmentReview?.required)
    return none('Check the original pages before choosing a load.');
  const id=sourceNumber(result,group);
  if(!id)return none('Check the BOL number before choosing a load.');
  const stored=new Map();
  for(const load of rows(businessStore?.loads).filter(visible)){
    const no=number(load);
    if(!no)continue;
    if(!stored.has(no))stored.set(no,[]);
    stored.get(no).push(load);
  }
  const matches=options.filter(candidate=>{
    if(candidate.shipmentFiling)return key(candidate.shipmentReference)===id;
    const no=number(candidate);
    const records=[candidate,...(stored.get(no)||[])];
    if(records.some(r=>sameBol(r,id)))return true;
    // Some rate confirmations reuse the exact BOL as the load number.
    return no===id&&!records.some(r=>bolValues(r).some(v=>key(v))||rows(r.stops).some(s=>visible(s)&&bolValues(s).some(v=>key(v))));
  });
  if(matches.length!==1)return none(matches.length?'This BOL number matches more than one load. Choose the correct folder.':'Choose a load for this BOL number.');
  const chosen=matches[0],no=number(chosen);
  const known=stored.get(no)||[];
  const explicit=group.fields.loadNumber;
  if(chosen.shipmentAmbiguous||chosen.brokerIdentityConflict||chosen.identityReviewV110326||
      known.length>1||options.filter(c=>number(c)===no).length>1||
      explicit?.status==='needs_review'||explicit?.value&&key(explicit.value)!==no&&
      !rows(chosen.aliases).some(a=>a?.kind==='load_number'&&a.source!=='load_info'&&key(a.value)===key(explicit.value)))
    return none('Check the load identity against the original.');
  const stops=rows(chosen.stops).filter(s=>s?.type==='delivery'&&stopHas(s,id));
  const stop=group.kind==='pod'&&stops.length===1?stops[0]:null;
  return {matched:true,automatic:true,requiresConfirmation:false,loadNo:chosen.loadNo,canonicalLoadId:chosen.id||'',
    source:'bol_number',broker:chosen.broker||'',candidates,stop,stopSequence:Number(stop?.deliverySequence||stop?.sequence||0),
    referenceOnly:!!chosen.shipmentFiling,shipmentReference:chosen.shipmentReference||'',
    reason:chosen.shipmentFiling?'BOL matches the recorded pickup.':'BOL number matches this load.'};
}
