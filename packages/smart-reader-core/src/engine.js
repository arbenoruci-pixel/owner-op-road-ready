import {ladingNumber} from './ladingNumber.js';
import {withOrderBolFields,orderBolDeliveryNote} from './orderBol.js';
import {bolCopy} from './bolCopy.js';
import {withCopyFields} from './copyFields.js';
import {normalizeInput,evidenceFor} from './input.js';
import {describeReaderDocument} from './documentDescription.js';
import {PROFILES,normalizeValue} from './profiles.js';
import {validateInvoice,validateUnloadingReceipt} from './validation.js';
import {pageFieldMatches} from './identifierChecks.js';
import {profileEvidence} from './classification.js';
import {partyKey} from './partyEvidence.js';
import {rateDateContext,expandShortYear,linkedCertificateContext} from './dateContext.js';
import {validateBol} from './bolChecks.js';
import {corroborateBolReference} from './barcodeEvidence.js';
import {shortFormDeliveryNote} from './shortFormDelivery.js';
import {withBolRowTotals} from './bolRowMeasurements.js';
import {reconcileBolMeasurements} from './measurementConsensus.js';
import {rateContinuation} from './rateContinuation.js';
import {contractRateContinuation} from './contractRate.js';
import {packetPageEvidence,packetEdge,sourcePageScope} from './packetEvidence.js';

// Fold cosmetic corporate commas, preserving word and identifier boundaries.
const semanticKey=(kind,value)=>kind==='party'?partyKey(value):String(value||'');

// Keep each exact provenance item once within a candidate's labels. Different
// pages, observations, quotes, boxes and confidence values remain distinct.
function appendUniqueEvidence(target, evidence) {
  const seen = new Set(target.map(item => JSON.stringify(item)));
  for (const item of evidence) {
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(item);
  }
}

function candidatesFor(pages, spec, dateContext=null) {
  const candidates=[];
  for (const page of pages) for (const match of pageFieldMatches(page,spec)) {
    const {observation,line,start,end}=match;
    const evidence=evidenceFor(page,observation,line,start,end);
    const expanded=spec.kind==='date'?expandShortYear(evidence.quote,dateContext):null;
    const normalized=normalizeValue(spec.kind,expanded??match.joinedValue??evidence.quote,match.labelLine?.text??line.text.slice(0,start));
    if(match.issue&&!normalized.issue)normalized.issue=match.issue;
    const key=JSON.stringify([normalized.value,normalized.issue==='layout_needs_review'?null:normalized.issue||null,evidence.quote.trim()]);
    let candidate=candidates.find(c=>c.key===key);
    if(!candidate){candidate={key,rawValue:evidence.quote,...normalized,evidence:[]};candidates.push(candidate);}
    if(normalized.issue&&!candidate.issue)candidate.issue=normalized.issue;
    if(expanded){candidate.labelEvidence??=[];appendUniqueEvidence(candidate.labelEvidence,dateContext.evidence);}
    candidate.evidence.push({...evidence,...(match.supportMethod?{supportMethod:match.supportMethod}:{}),...(normalized.issue?{matchIssue:normalized.issue}:{})});
    if(match.continuations){candidate.continuationEvidence??=[];for(const tail of match.continuations)candidate.continuationEvidence.push(evidenceFor(page,observation,tail.line,tail.start,tail.end));}
    if(match.continuation){const tail=match.continuation;candidate.continuationEvidence??=[];candidate.continuationEvidence.push(evidenceFor(page,observation,tail.line,tail.start,tail.end));if(match.continuationKind)candidate.continuationKind=match.continuationKind;}
    for(const labelLine of [match.labelLine,...(match.extraLabelLines||[])].filter(Boolean)){candidate.labelEvidence??=[];appendUniqueEvidence(candidate.labelEvidence,[evidenceFor(page,observation,labelLine,0,labelLine.text.length)]);}
  }
  return candidates.map(({key,...candidate})=>candidate);
}

// Generic/specific receipts and BOL/POD can be two reads of the same page.
// Require a supported, identical document number in both observations;
// missing, weak or conflicting identifiers must keep the identity unresolved.
function sameRefinedDocument(page, generic, specialized) {
  const field=generic.kind==='other_expense'&&['unloading_receipt','fuel_receipt'].includes(specialized.kind)?'receiptNumber'
    :generic.kind==='bol'&&specialized.kind==='pod'?'bolNumber':null;
  if(!field)return false;
  const spec=PROFILES.find(profile=>profile.id===specialized.kind).fields[field];
  // A matching pair cannot overrule a different number in a third read.
  const pageReference=extractField([page],spec);
  if(pageReference.status!=='supported'||pageReference.value===null)return false;
  const fields=[generic,specialized].map(vote=>{
    const observation=page.observations.find(item=>item.id===vote.evidence.observationId);
    return extractField([{...page,observations:[observation]}],spec);
  });
  return fields.every(field=>field.status==='supported'&&field.value===pageReference.value);
}

const isSertifiStamp=vote=>vote.kind==='signing_certificate'&&(vote.method==='sertifi_signature'||vote.method==='combined_observations'&&vote.basis==='sertifi_signature');

function classifyPage(page) {
  const votes=[];
  for(const observation of page.observations){
    const lines=observation.lines.filter(l=>l.text.trim());
    for(const profile of PROFILES){
      const support=profileEvidence(lines,profile);
      if(support){const evidence=support.lines.map(line=>evidenceFor(page,observation,line,0,line.text.length));votes.push({kind:profile.id,method:support.method,evidence:evidence[0],supportingEvidence:evidence.slice(1)});}
    }
  }
  const origins=new Map(page.observations.flatMap(observation=>observation.lines.map(line=>[line,observation]))),pooled=[...origins.keys()];
  const lineIndices=new Map(page.observations.flatMap(observation=>observation.lines.map((line,index)=>[line,index])));
  for(const profile of PROFILES){
    if(votes.some(vote=>vote.kind===profile.id))continue;
    const support=profileEvidence(pooled,profile,{lineIndices});if(!support)continue;
    const evidence=support.lines.map(line=>evidenceFor(page,origins.get(line),line,0,line.text.length));
    votes.push({kind:profile.id,method:'combined_observations',basis:support.method,evidence:evidence[0],supportingEvidence:evidence.slice(1)});
  }
  // Same-heading refinements remain local to an observation. A generic
  // receipt may also refine across reads when its receipt number agrees.
  const copy=bolCopy(page);
  if(copy&&!votes.length){
    const [evidence,...supportingEvidence]=copy.evidence.shipperNumber;
    votes.push({kind:'bol',method:'numbered_shipper_copy',evidence,supportingEvidence});
  }
  const lading=!votes.length&&ladingNumber(page);
  if(lading){
    const [evidence,...supportingEvidence]=lading.evidence;
    votes.push({kind:'bol',method:'lading_header',evidence,supportingEvidence});
  }
  const ratePage=votes.some(vote=>vote.kind==='rate_confirmation');
  const refined=votes.filter(vote=>!(ratePage&&isSertifiStamp(vote))&&!votes.some(other=>other!==vote
    &&(other.evidence.observationId===vote.evidence.observationId
      &&(PROFILES.find(p=>p.id===other.kind)?.refines?.includes(vote.kind)&&other.evidence.lineId===vote.evidence.lineId
        ||PROFILES.find(p=>p.id===vote.kind)?.fallback&&vote.method==='field_structure'&&other.kind!==vote.kind)
      ||sameRefinedDocument(page,vote,other))));
  const kinds=[...new Set(refined.map(v=>v.kind))];
  const references=Object.fromEntries(PROFILES.map(profile=>{let field=extractField([page],profile.fields[profile.identity]);if(profile.id==='bol')field=corroborateBolReference([page],field);return [profile.id,field.status==='supported'&&field.value!==null?[field.value]:[]];}));
  if(lading&&!references.bol.length)references.bol=[lading.value];
  return {...(copy&&kinds.length===1&&['bol','pod'].includes(kinds[0])?{numberedCopy:true}:{}),kind:kinds.length===1?kinds[0]:'unknown',status:kinds.length>1?'conflicting':kinds.length?refined.some(v=>['heading','fuel_transaction'].includes(v.method))?'supported':'needs_review':'unknown',evidence:refined,references};
}

function makeGroups(pages, identities) {
  const groups=[], signals=pages.length>1?pages.map(packetPageEvidence):[];
  const indexById=new Map(pages.map((page,index)=>[page.id,index]));
  for(let i=0;i<pages.length;i++){
    const page=pages[i],identity=identities[i],previous=groups.at(-1),refs=[...new Set(identity.references[identity.kind]||[])];
    const previousIdentity=previous&&PROFILES.find(p=>p.id===previous.kind),continuationRefs=previousIdentity?[...new Set(identity.references[previousIdentity.id]||[])]:[];
    const partyKeys=previousIdentity?.partyKeys||[],previousPages=previous?pages.filter(p=>previous.pageIds.includes(p.id)):[];
    const conflictingParties=previousIdentity&&partyKeys.some(key=>{const spec=previousIdentity.fields[key];const before=candidatesFor(previousPages,spec).map(c=>semanticKey(spec.kind,c.value)).filter(Boolean),after=candidatesFor([page],spec).map(c=>semanticKey(spec.kind,c.value)).filter(Boolean);return before.length&&after.length&&new Set([...before,...after]).size>1;});
    // A stamp-only vote on a terms page can yield only after the existing
    // continuation checks establish its relationship to a real primary rate.
    // Explicit certificate headings retain their own document boundary.
    const certificate=PROFILES.find(profile=>profile.id==='signing_certificate');
    const stampOnly=identity.kind==='signing_certificate'&&identity.evidence.every(isSertifiStamp)
      &&!page.observations.some(o=>o.lines.some(line=>certificate.heading.test(line.text)));
    const contractContinuation=previous?.kind==='rate_confirmation'&&contractRateContinuation(previousPages,page,identity);
    const continuation=contractContinuation||previous?.kind==='rate_confirmation'&&rateContinuation(previousPages,page,stampOnly?{...identity,kind:'unknown'}:identity,previousIdentity);
    const matchingReference=continuationRefs.length===1&&continuationRefs[0]===previous?.reference||contractContinuation&&continuationRefs.length===0;
    const canJoin=previous&&(previousIdentity?.joinPages!==false||continuation)&&previous.kind!=='unknown'&&identity.status!=='conflicting'&&!conflictingParties&&previous.reference&&matchingReference&&(continuation||identity.kind===previous.kind||identity.kind==='unknown');
    const edge=previous&&packetEdge(signals[indexById.get(previous.pageIds[0])],signals[i-1],signals[i],previous.kind,identity.kind);
    const openContinuation=edge?.join&&identity.status==='unknown'&&previous.identityStatus==='unknown';
    if(!identity.numberedCopy&&!identities[i-1]?.numberedCopy&&!edge?.block&&(canJoin||openContinuation)){
      if(stampOnly)Object.assign(identity,{kind:'unknown',status:'unknown',evidence:[]});
      previous.pageIds.push(page.id);
      if(openContinuation&&edge.review)previous.boundaryReview=true;
      continue;
    }
    groups.push({id:`document-${groups.length+1}`,kind:identity.kind,role:PROFILES.find(p=>p.id===identity.kind)?.role||'primary',pageIds:[page.id],reference:refs.length===1?refs[0]:null,boundaryReview:i>0&&!(identity.numberedCopy&&identities[i-1].numberedCopy)&&(identity.kind==='unknown'||!refs.length||identity.kind===previous.kind&&previous.reference===null),identityStatus:refs.length>1?'conflicting':identity.status});
  }
  return groups;
}

function extractField(pages, spec, dateContext=null) {
  const candidates=candidatesFor(pages,spec,dateContext),valid=candidates.filter(c=>c.value!==null);
  const supportedValues=new Set(valid.filter(c=>c.evidence.some(e=>!e.matchIssue&&(e.recognizerConfidence===null||e.recognizerConfidence>=.8))).map(c=>semanticKey(spec.kind,c.value)));
  const values=[...new Set(valid.map(c=>semanticKey(spec.kind,c.value)))];
  const issues=[...new Set(candidates.map(c=>['layout_needs_review','damaged_label','label_needs_review'].includes(c.issue)&&supportedValues.has(semanticKey(spec.kind,c.value))?null:c.issue).filter(Boolean))];
  if(values.length>1)issues.push('conflicting_reads');
  if(candidates.some(c=>!supportedValues.has(semanticKey(spec.kind,c.value))&&[...c.evidence,...(c.labelEvidence||[])].some(e=>e.recognizerConfidence!==null&&e.recognizerConfidence<.8)))issues.push('weak_recognition');
  if(!candidates.length&&spec.required)issues.push('required_field_missing');
  const uniqueIssues=[...new Set(issues)];
  const supportedCandidates=valid.filter(c=>supportedValues.has(semanticKey(spec.kind,c.value)));
  const chosen=values.length===1&&supportedCandidates.length?supportedCandidates[0]:null;
  return {label:spec.label,kind:spec.kind,required:spec.required,...(spec.displayWhenFound?{displayWhenFound:true}:{}),status:!candidates.length?'missing':uniqueIssues.length?'needs_review':chosen?'supported':'needs_review',value:chosen&&!uniqueIssues.length?chosen.value:null,candidates,issues:uniqueIssues};
}

export function fieldsForProfile(pages,kind,dateContext=null) {
  const profile=PROFILES.find(p=>p.id===kind);
  const fields=profile?Object.fromEntries(Object.entries(profile.fields).map(([key,spec])=>[key,extractField(pages,spec,dateContext)])):{};
  if(['bol','pod'].includes(kind)&&pages.length===1&&fields.bolNumber.status==='missing'){
    const header=ladingNumber(pages[0]);
    if(header)fields.bolNumber={...fields.bolNumber,status:'supported',value:header.value,candidates:header.candidates,
      issues:[],supportMethod:'lading_header'};
  }
  if(kind==='bol'){fields.bolNumber=corroborateBolReference(pages,fields.bolNumber);return withOrderBolFields(withCopyFields(withBolRowTotals(reconcileBolMeasurements(fields),pages),pages),pages);}
  return kind==='pod'?withOrderBolFields(withCopyFields(withBolRowTotals(fields,pages),pages),pages):fields;
}

export function describeGroups(groups,pages,identities) {
  const rateContexts=groups.filter(g=>g.kind==='rate_confirmation').map(group=>{
    const groupPages=pages.filter(p=>group.pageIds.includes(p.id));
    return {id:group.id,pages:groupPages,context:rateDateContext(groupPages,pages,identities)};
  });
  return groups.map(group=>{
    const profile=PROFILES.find(p=>p.id===group.kind),groupPages=pages.filter(p=>group.pageIds.includes(p.id));
    const context=group.kind==='rate_confirmation'?rateContexts.find(r=>r.id===group.id)?.context
      :group.kind==='signing_certificate'?linkedCertificateContext(groupPages,rateContexts):null;
    const fields=fieldsForProfile(groupPages,group.kind,context);
    const checks=group.kind==='invoice'?validateInvoice(fields):group.kind==='unloading_receipt'?validateUnloadingReceipt(fields):group.kind==='bol'?validateBol(groupPages,fields):[];
    const copy=fields.shipperNumber?.value&&groupPages.length===1&&bolCopy(groupPages[0]);
    const deliveryReview=group.kind==='bol'&&groupPages.length===1&&!group.boundaryReview&&
      (copy?.receiverReview?{reason:'receiver_print',evidence:copy.evidence.receiverReview}:
        (fields.bolNumber?.status==='supported'&&shortFormDeliveryNote(groupPages[0]))||orderBolDeliveryNote(groupPages[0]));
    return {...group,...(deliveryReview?{deliveryReview}:{}),...sourcePageScope(groupPages),label:profile?.label||'Uncategorized document',description:describeReaderDocument(groupPages),fields,checks,requiresReview:true,canAutoFile:false};
  });
}

export function readDocument(input) {
  const {documentId,pages}=normalizeInput(input),identities=pages.map(classifyPage);
  const documents=describeGroups(makeGroups(pages,identities),pages,identities);
  return {contractVersion:1,engine:'owned-smart-reader',engineVersion:'0.3.36',documentId,pages,pageIdentities:pages.map((p,i)=>({pageId:p.id,...identities[i]})),documents,pageCount:pages.length,unreadablePageIds:pages.filter(p=>!p.observations.some(o=>o.lines.some(l=>l.text.trim()))).map(p=>p.id),calibration:{status:'not_calibrated',automaticAcceptance:false},reviewRevision:0,corrections:[]};
}
