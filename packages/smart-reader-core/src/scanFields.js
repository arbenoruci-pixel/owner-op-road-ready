import {resolveEvidence} from './input.js';
import {isDocumentParty} from './fieldGuards.js';
import {isNumberedRateTable} from './numberedRate.js';
import {sourceRateStops} from './rateStopProjection.js';
import {hasCarrierTender,hasRateStructure} from './rateVocabulary.js';
import {documentReferences} from './documentReference.js';

const mapping={bolNo:'bolNumber',sealNumber:'sealNumber',externalDocumentNumber:'externalDocumentNumber',shipmentNumber:'shipmentNumber',shipper:'shipper',consignee:'consignee',carrierName:'carrier',trailerNo:'trailerNumber',
  poNumber:'poNumber',documentDate:'documentDate',deliveryDate:'deliveryDate',weight:'weight',netWeight:'netWeight',tareWeight:'tareWeight',totalUnits:'totalUnits',temperature:'temperature'};
const referenceKinds={bolNo:'bol_number',poNumber:'po_number',trailerNo:'trailerNo'};
const aliases={shipper:'origin',consignee:'destination',documentDate:'date'};
const bolWarning='BOL number was not verified from its label. Check the original.';
const dateWarning='Document date was not read. Enter it after checking the original.';
const payWarning='Agreed carrier pay was not found under a payment label. Fees and detention amounts are excluded.';
const layoutWarning='Some fields could not be verified beside their labels. Check Reader preview and the original.';

// A certificate may accompany one RateCon without supplying any load fields.
// Require an exact, strong envelope match; mixed or unlinked packets stay guarded.
function linkedRateCertificates(result,doc){
  if(doc?.kind!=='rate_confirmation')return false;
  const primaryRefs=documentReferences(result.pages.filter(page=>doc.pageIds.includes(page.id))),refs=documentReferences(result.pages);
  // Supporting audit pages retain their own boundaries. Only this primary
  // group's evidence may fill fields; this does not authorize automatic filing.
  if(result.documents.every(other=>other===doc||other.kind==='signing_certificate'&&other.role==='supporting'&&other.identityStatus==='supported'&&!other.fields.documentReference?.candidates?.length&&result.pages.filter(page=>other.pageIds.includes(page.id)).every(page=>page.observations.some(o=>o.lines.some(l=>/^\s*Highway Audit Report\s*$/i.test(l.text))))))return true;
  if(!primaryRefs.length||new Set(refs.map(ref=>ref.value)).size!==1||refs.some(ref=>ref.line.confidence!==null&&ref.line.confidence<.8))return false;
  return result.documents.every(other=>other===doc||other.kind==='signing_certificate'&&other.role==='supporting'
    &&other.fields.documentReference?.status==='supported'&&other.fields.documentReference.value===refs[0].value);
}

const sourceKinds={load_invoice:'invoice',lumper_receipt:'unloading_receipt'};
const sourceKeys={invoiceNumber:'invoiceNo',receiptNumber:'receiptNo',bolNumber:'bolNo',loadNumber:'loadNo',trailerNumber:'trailerNo',carrier:'carrierName',vendor:'vendor',merchant:'merchant',date:'documentDate',invoiceDate:'documentDate',receiptDate:'documentDate',unitNumber:'unitNumber'};

function genericFieldMapping(sourceFields,selectedType){
  const fields=sourceFields||{};
  const mapped=Object.fromEntries(Object.keys(fields).map(key=>[sourceKeys[key]||key,key]));
  // Expense writers consume merchant first, then vendor. Keep those equivalent
  // legacy slots on the same source reading, including clearing stale guesses
  // when that reading is missing or disputed. Never touch unrelated fields.
  if(fields.merchant&&!fields.vendor)mapped.vendor='merchant';
  if(fields.vendor&&!fields.merchant)mapped.merchant='vendor';
  if(selectedType==='fuel_receipt'&&fields.merchant)mapped.fuelProvider='merchant';
  if(fields.unitNumber)mapped.truckNumber='unitNumber';
  const dateKey=Object.keys(fields).find(key=>sourceKeys[key]==='documentDate');
  if(dateKey)mapped.date=dateKey;
  return mapped;
}

// Derive the filing display from this exact scan's current source review.
// The raw analysis and review stay immutable; load assignment and duty links
// remain the driver's choices. Source support never means automatic filing.
export function scanWithSourceFields(analysis,review,selectedType){
  if(!analysis||review?.analysis!==analysis||!selectedType)return analysis;
  const result=review.result,doc=result?.documents?.[0],proof=result?.automaticReading;
  const automatic=Boolean(proof?.ready&&proof.revision===result.reviewRevision&&proof.kind===doc?.kind&&proof.filingType===selectedType);
  if(result?.engine!=='owned-smart-reader'||(result.documents.length!==1&&!linkedRateCertificates(result,doc))||!automatic&&![selectedType,sourceKinds[selectedType]].includes(doc?.kind)
    ||analysis.typeEvidenceV110334?.mixedDocuments)return analysis;
  const rate=selectedType==='rate_confirmation';
  if(rate&&!automatic&&!result.pages.some(page=>page.observations.some(o=>(isNumberedRateTable(o.lines)||hasRateStructure(o.lines)||hasCarrierTender(o.lines)))))return analysis;
  const delivery=selectedType==='delivery_order',shipping=['bol','pod'].includes(selectedType);
  const genericMapping=genericFieldMapping(doc.fields,selectedType);
  const fieldMapping=delivery?{loadNo:'loadNumber',poNumber:'poNumber',shipper:'shipper',consignee:'consignee',carrierName:'carrier',documentDate:'date'}:rate?{loadNo:'loadNumber',gross:'totalRate',total:'totalRate',documentDate:'documentDate',pickupDate:'pickupDate',deliveryDate:'deliveryDate',equipment:'equipment',miles:'miles',broker:'broker',carrierName:'carrier',shipper:'shipper',consignee:'consignee',pickupAddress:'pickupAddress',deliveryAddress:'deliveryAddress',pickupAppointment:'pickupAppointment',deliveryAppointment:'deliveryAppointment',origin:'pickupCity',destination:'deliveryCity'}:shipping?mapping:genericMapping;
  const fields={...(automatic?{}:analysis.fields)},fieldEvidence={...(automatic?{}:analysis.fieldEvidence)},fieldConfidence={...(automatic?{}:analysis.fieldConfidence)};
  const oldReview=analysis.evidenceReviewV11036||{},evidence={...oldReview.evidence},accepted=[],proofs={},savedWarnings=[];
  for(const [key,ownedKey]of Object.entries(fieldMapping)){
    const field=doc.fields[ownedKey];if(!field)continue;
    if(shipping&&['sealNumber','externalDocumentNumber'].includes(key)&&field.status==='missing')continue;
    const alias=rate||!shipping?null:aliases[key],replaceAlias=alias&&fields[alias]===fields[key];
    if(replaceAlias){delete fields[alias];delete fieldEvidence[alias];delete fieldConfidence[alias];delete evidence[alias];}
    delete fields[key];delete fieldEvidence[key];delete fieldConfidence[key];delete evidence[key];
    if(key==='weight'){delete fields.weightUnit;delete fieldEvidence.weightUnit;delete evidence.weightUnit;}
    if(automatic&&field.correction?.origin!=='machine')continue;
    if(!['supported','confirmed'].includes(field.status)||typeof field.value!=='string'||!field.value)continue;
    if(field.kind==='party'&&!isDocumentParty(field.value)){
      savedWarnings.push('The saved '+field.label.toLowerCase()+' value looks like a form label. Check the company name on the original.');continue;
    }
    const pageSource=field.status==='confirmed'&&field.correction?.sourcePage;
    const validPage=pageSource&&doc.pageIds.includes(pageSource.pageId)&&result.pages.some(page=>page.id===pageSource.pageId
      &&page.observations.some(observation=>observation.sourceImageId&&observation.sourceImageId===pageSource.sourceImageId));
    const references=field.correction?.evidence?[field.correction.evidence]:(field.candidates||[])
      .filter(candidate=>candidate.value===field.value).flatMap(candidate=>[...candidate.evidence,...(candidate.continuationEvidence||[])]);
    const valid=references.filter(ref=>{try{return doc.pageIds.includes(ref.pageId)&&!!resolveEvidence(result,ref);}catch{return false;}});
    if(!valid.length&&!validPage)continue;
    fields[key]=field.value;accepted.push(key);
    if(replaceAlias)fields[alias]=field.value;
    proofs[key]={status:field.status,value:field.value,evidence:valid,...(validPage?{sourcePage:pageSource}:{})};
    evidence[key]=fieldEvidence[key]={fieldLabel:field.label,value:field.value,source:field.status==='confirmed'?(field.correction?.origin==='machine'?'machine_confirmed':'driver_confirmed'):'document_text',
      status:field.status==='confirmed'?'confirmed':'read',excerpt:[...new Set(valid.map(ref=>ref.quote))].join('\n').slice(0,350)};
  }
  // Shipper and equipment identifiers are separate from the broker's load.
  if(shipping&&!doc.fields.loadNumber?.value){
    const secondary=[proofs.shipmentNumber?.value,proofs.sealNumber?.value,proofs.externalDocumentNumber?.value].filter(Boolean);
    if(secondary.includes(String(fields.loadNo||'').trim())){
      delete fields.loadNo;delete fieldEvidence.loadNo;delete fieldConfidence.loadNo;delete evidence.loadNo;
    }
    if(Array.isArray(fields.references))fields.references=fields.references.filter(ref=>ref.kind!=='load_number'||!secondary.includes(String(ref.value).trim()));
  }
  if(rate)fields.stops=sourceRateStops(fields,proofs);
  const fieldReferenceKinds=delivery?{...referenceKinds,loadNo:'load_number'}:referenceKinds;
  fields.references=(Array.isArray(fields.references)?fields.references:[]).filter(ref=>!Object.values(fieldReferenceKinds).includes(ref.kind));
  for(const key of accepted)if(fieldReferenceKinds[key])fields.references.push({kind:fieldReferenceKinds[key],value:fields[key],source:'reader_source'});
  fields.readerSourceFieldsV110393={engineVersion:result.engineVersion,documentId:result.documentId,reviewRevision:result.reviewRevision,fields:proofs};
  const removed=(analysis.layoutGuardV110337?.removedFields||[]).filter(key=>!accepted.includes(key));
  const issues=(oldReview.issues||[]).filter(issue=>!(issue===bolWarning&&accepted.includes('bolNo')
    ||issue===dateWarning&&accepted.includes('documentDate')||issue===payWarning&&rate&&accepted.includes('gross')
    ||issue===layoutWarning&&analysis.layoutGuardV110337&&!removed.length));
  if(shipping&&!fields.bolNo&&!issues.includes(bolWarning))issues.push(bolWarning);
  for(const warning of savedWarnings)if(!issues.includes(warning))issues.push(warning);
  return {...analysis,fields,fieldEvidence,fieldConfidence,needsReview:true,routing:{...analysis.routing,autoFile:false},
    ...(analysis.layoutGuardV110337?{layoutGuardV110337:{...analysis.layoutGuardV110337,removedFields:removed}}:{}),
    evidenceReviewV11036:{...oldReview,evidence,issues}};
}
