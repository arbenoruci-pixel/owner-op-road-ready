import {bolLoadMatch} from './bolLoad.js';
import {disputedBol} from './bolChoices.js';
import {partialShippingPage} from '../../packages/smart-reader-core/src/shortFormDelivery.js';
import {PROFILES,normalizeValue} from '../../packages/smart-reader-core/src/profiles.js';
import {receiptAmountQuoted} from '../../packages/smart-reader-core/src/receiptEvidence.js';
import {coreKindForVisual,visualKindForCore} from './receiptKind.js';
import {fieldsForProfile} from '../../packages/smart-reader-core/src/engine.js';
import {SMART_READING_VERSION,SMART_FIELDS} from './smartReading.js';

export const AUTOMATIC_REQUIRED={bol:['bolNumber','shipper','consignee','documentDate'],pod:['bolNumber','shipper','consignee','deliveryDate'],
  rate_confirmation:['loadNumber','totalRate','pickupDate','shipper','consignee'],delivery_order:['loadNumber','shipper','consignee'],
  delivery_receipt:['bolNumber'],fuel_receipt:['merchant','total','gallons'],unloading_receipt:['receiptNumber','amount','total'],receipt:['merchant','total'],invoice:['invoiceNumber','vendor','total'],packing_list:['poNumber','shipper','consignee']};
const dateKeys=['deliveryDate','documentDate','date','receiptDate','invoiceDate','pickupDate'];
const norm=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export function normalizeAutomaticValue(kind,raw,{year=new Date().getFullYear()}={}){
  if(typeof raw!=='string'||!raw.trim())return {value:null};
  if(['date','ship_date'].includes(kind)){
    const match=/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(raw.trim());
    // Road Ready's US trucking documents use month/day/year. Keep this
    // explicit convention in provenance; never resolve a missing date.
    if(match){const y=match[3].length===2?2000+Number(match[3]):Number(match[3]),m=Number(match[1]),d=Number(match[2]);
      const value=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      if(Math.abs(y-year)>2)return {value:null};
      const parsed=new Date(value+'T00:00:00Z');
      return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value?{value,convention:'US month/day/year'}:{value:null};
    }
  }
  const value=normalizeValue(kind,raw);
  if(['date','ship_date'].includes(kind)&&value.value&&Math.abs(Number(value.value.slice(0,4))-year)>2)return {value:null};
  return value.issue?{value:null}:value;
}
export function applyAutomaticReading(result,reading,{groupId,pageId,sourceImageId,imageHash,originalHash,expectedRevision,year}={}){
  const group=result?.documents?.find(g=>g.id===groupId),page=result?.pages?.find(p=>p.id===pageId);
  if(!group||result.reviewRevision!==expectedRevision||!group.pageIds.includes(pageId)||sourceImageId!==`${result.documentId}:${pageId}:original`
    ||!page?.observations.some(o=>o.sourceImageId===sourceImageId)||reading?.version!==SMART_READING_VERSION||reading.imageHash!==imageHash
    ||!(/^[a-f0-9]{64}$/.test(imageHash||'')&&/^[a-f0-9]{64}$/.test(originalHash||''))||reading.origin!=='machine'||reading.passes!==2)throw new Error('The page changed. Read the current original again.');
  const originalKind=reading.kind;
  const deliveryDate=reading.fields?.find(f=>f.field==='deliveryDate');
  const shippingKinds=reading.shipmentIdentity?.kinds;
  const shippingPair=shippingKinds?.length===2&&shippingKinds.every(k=>['bol','pod'].includes(k))&&
    ['bol','pod'].includes(originalKind);
  const uncertain=shippingPair&&(
    shippingKinds[0]!==shippingKinds[1]||['uncertain','none'].includes(reading.delivery)||
    (reading.issues||[]).some(i=>['delivery_acknowledgement_uncertain','receiver_acknowledgement_missing','delivery_type_conflict'].includes(i))||
    originalKind==='pod'&&!normalizeAutomaticValue('date',deliveryDate?.rawValue,{year}).value);
  const pendingPod=uncertain&&(reading.issues||[]).every(i=>['document_type_uncertain','delivery_acknowledgement_uncertain',
    'receiver_acknowledgement_missing','delivery_type_conflict'].includes(i));
  // An unresolved receipt is a suggestion only. Keep the agreed identifier
  // even if names or totals are absent. No appointment or pickup date can
  // substitute for the date on the receiver's acknowledgement.
  if(pendingPod)reading={...reading,kind:'pod',delivery:'uncertain',
    fields:reading.fields.filter(f=>SMART_FIELDS.bol.includes(f.field))};
  const next=structuredClone(result),target=next.documents.find(g=>g.id===groupId);
  const reason=reading.verified!==true&&!pendingPod?'Reading needs attention':result.documents.length!==1||result.pages.length!==1||result.pageCount!==1||group.pageIds.length!==1||group.boundaryReview?'Check the document pages together':
    group.typeCorrection?.origin==='human'||Object.values(group.fields).some(f=>f.correction?.origin==='human')?'Your checked details are kept':null;
  const proof={version:1,documentId:result.documentId,groupId,pageId,sourceImageId,imageHash,originalHash,origin:'machine',method:reading.method,model:reading.model,checkedAt:reading.checkedAt,passes:2,ready:false,issues:[...(reading.issues||[])],unresolved:[...(reading.unresolved||[])],fieldIssues:structuredClone(reading.fieldIssues||[])};
  next.automaticReading=proof;
  if(reason){proof.message=reason;return next;}
  if(pendingPod)Object.assign(proof,{filingScope:'shipment_document',deliveryStatus:'unverified',reportedKind:originalKind,needsDeliveryReview:true});
  if(disputedBol(target)){
    proof.message='Check the different BOL numbers against the original.';
    return next;
  }
  const localNumber=target.fields.bolNumber;
  const visualNumber=reading.fields?.find(r=>r.field==='bolNumber');
  if(shippingPair&&localNumber?.supportMethod==='lading_header'&&visualNumber&&visualNumber.rawValue!==localNumber.value){
    target.fields.bolNumber={...localNumber,status:'needs_review',value:null,issues:['conflicting_reads']};
    target.reference=null;
    proof.message='Check the BOL number on the original. The readings differ.';
    return next;
  }
  // A local note in the delivery area and a visual BOL interpretation need
  // one decision. Filing a shipment-only fallback would hide the possible POD.
  if(target.deliveryReview&&originalKind==='bol'&&target.fields.bolNumber?.value){
    proof.needsDeliveryReview=true;
    proof.message='Check the possible delivery signature on the original.';
    return next;
  }
  // 'receipt' is the visual API name; other_expense is the app's generic
  // receipt profile. A broad receipt observation cannot certify or erase a
  // narrower OCR type (fuel, meal, parking or unloading).
  const localProfile=PROFILES.find(p=>p.id===target.kind);
  const specializedReceipt=reading.kind==='receipt'&&localProfile?.id!=='other_expense'
    &&(localProfile?.family==='expense'||localProfile?.id==='unloading_receipt'||localProfile?.fields.amountPaid);
  if(reading.kind==='receipt'&&!specializedReceipt&&localProfile&&localProfile.id!=='other_expense'){
    proof.message='Check the document type against the original';return next;
  }
  const profile=specializedReceipt?localProfile:PROFILES.find(p=>p.id===coreKindForVisual(reading.kind));
  if(!profile||!SMART_FIELDS[reading.kind])return next;
  if(target.kind!==profile.id)Object.assign(target,{kind:profile.id,label:profile.label,role:profile.role||'primary',fields:fieldsForProfile(next.pages.filter(p=>target.pageIds.includes(p.id)),profile.id)});
  const sourcePage={pageId,pageNumber:page.number,sourceImageId,boxScope:'page',imageHash,originalHash};
  if(!specializedReceipt){
    target.identityStatus='confirmed';
    target.typeCorrection={kind:profile.id,sourcePage,origin:'machine',confirmed:true,method:reading.method,delivery:reading.delivery,trainingEligible:false};
  }
  const receiptReading=reading.kind==='receipt'||reading.kind==='fuel_receipt';
  const profileKey=key=>key==='date'&&profile.id==='unloading_receipt'?'receiptDate':key==='vendor'&&reading.kind==='fuel_receipt'?'merchant':key;
  // Retain OCR candidates for inspection, while only agreed image values
  // can enter the automatic filing payload.
  for(const key of SMART_FIELDS[reading.kind]){
    const ownedKey=profileKey(key),field=target.fields[ownedKey];
    if(key==='bolNumber'&&field?.supportMethod==='lading_header'&&!visualNumber)continue;
    if(field?.calculation?.method==='sum_item_rows'&&!reading.fields?.some(r=>r.field===key))continue;
    if(field&&!specializedReceipt)target.fields[ownedKey]={...field,value:null,status:field.candidates?.length?'needs_review':'missing',correction:null};
  }
  for(const row of reading.fields||[]){
    const key=profileKey(row.field);
    if(!SMART_FIELDS[reading.kind].includes(row.field)||!target.fields[key]||!Array.isArray(row.quotes)||row.quotes.length!==2||row.quotes.some(q=>typeof q!=='string'||!q.replace(/\s+/g,' ').toUpperCase().includes(row.rawValue.toUpperCase())))continue;
    if(receiptReading&&row.quotes.some(quote=>!receiptAmountQuoted(key,row.rawValue,quote))){
      proof.unresolved.push(key);continue;
    }
    if(receiptReading&&key==='merchant'&&reading.fields.some(other=>other!==row&&profileKey(other.field)===key&&other.rawValue.toLowerCase()!==row.rawValue.toLowerCase())){
      if(!proof.unresolved.includes(key))proof.unresolved.push(key);
      continue;
    }
    const field=target.fields[key],normalized=normalizeAutomaticValue(field.kind,row.rawValue,{year});
    if(!normalized.value){proof.unresolved.push(row.field);continue;}
    if(field.calculation?.method==='sum_item_rows'){
      // A quoted individual row is not a grand total. Keep discrepancies
      // reviewable, without attaching printed-total provenance to a sum.
      if(field.candidates?.[0]?.value!==normalized.value){
        proof.unresolved.push(key);
        target.fields[key]={...field,status:'needs_review',issues:['conflicting_reads'],value:null};
        continue;
      }
      delete field.calculation;
      field.label=profile.fields[key].label;
    }
    const correction={documentId:result.documentId,groupId,field:key,sourcePage,rawValue:row.rawValue,value:normalized.value,
      sourceQuote:null,visualQuotes:row.quotes,origin:'machine',confirmed:true,method:reading.method,model:reading.model,
      checkedAt:reading.checkedAt,...(normalized.convention?{dateConvention:normalized.convention}:{}),trainingEligible:false};
    target.fields[key]={...field,value:normalized.value,status:'confirmed',issues:[],correction};
  }
  next.reviewRevision++;
  proof.revision=next.reviewRevision;proof.kind=profile.id;if(profile.id!==reading.kind)proof.reportedKind=reading.kind;proof.filingType=profile.filingType||profile.id;
  const filingDates=reading.kind==='pod'?dateKeys:reading.kind==='rate_confirmation'?['pickupDate','documentDate','deliveryDate']:['documentDate','date','receiptDate','invoiceDate','pickupDate','deliveryDate'];
  proof.date=filingDates.map(k=>target.fields[k]).find(f=>f?.correction?.origin==='machine'&&/^\d{4}-\d{2}-\d{2}$/.test(f.value))?.value||'';
  const missing=(AUTOMATIC_REQUIRED[reading.kind]||[]).filter(k=>target.fields[k]?.correction?.origin!=='machine');
  const disputedReceiptAmounts=receiptReading?proof.unresolved.filter(key=>['total','amountPaid','amountDue'].includes(key)):[];
  const disputedTotals=['weight','totalUnits'].filter(k=>target.fields[k]?.calculation&&target.fields[k]?.issues?.includes('conflicting_reads'));
  missing.push(...disputedTotals);
  proof.ready=!specializedReceipt&&!missing.length&&!disputedReceiptAmounts.length&&Boolean(proof.date);
  proof.missing=[...new Set([...missing,...disputedReceiptAmounts,...(!proof.date?['documentDate']:[])])];
  proof.message=proof.ready?'Read and checked automatically':`Check ${[...new Set(proof.missing)].map(k=>target.fields[k]?.label||'document date').join(', ')}`;
  if(pendingPod){
    proof.ready=false;proof.date='';
    proof.message='POD suggested. Check the receiver signature and delivery date.';
    const bol=target.fields.bolNumber;
    if(!target.reference&&bol?.correction?.origin==='machine')target.reference=bol.value;
  }
  if(['pod','bol'].includes(profile.id)&&partialShippingPage(page)){
    proof.ready=false;
    proof.message='Check the other pages before filing the complete document.';
  }
  if(specializedReceipt)proof.message='Check the details for this '+profile.label.toLowerCase();
  target.requiresReview=!proof.ready;target.canAutoFile=false;
  return next;
}

// Exact, typed identifiers must name one folder. An active load, a similar
// route, or a high score alone never establishes automatic filing identity.
export function automaticFolder(result,candidates=[]){
  const proof=result?.automaticReading,group=result?.documents?.find(g=>g.id===proof?.groupId);
  if(!proof?.ready||proof.revision!==result.reviewRevision||!group)return null;
  const keys=['bol','pod'].includes(group.kind)?['bolNumber']:['bolNumber','loadNumber','poNumber'];
  const refs=keys.map(k=>({key:k,value:norm(group.fields[k]?.correction?.origin==='machine'?group.fields[k].value:'')})).filter(r=>r.value.length>=4&&/\d/.test(r.value));
  const matching=new Map();
  for(const ref of refs){
    const kinds=ref.key==='bolNumber'?['bol_number','bol']:ref.key==='poNumber'?['po_number','pickup_number','sales_order']:['load_number','order_number','leg_number'];
    for(const c of candidates){
      const values=[...(ref.key==='loadNumber'?[c.loadNo]:[]),...(c.aliases||[]).filter(a=>kinds.includes(a.kind)).map(a=>a.value),
        ...(c.stops||[]).flatMap(s=>ref.key==='bolNumber'?[s.bolNumber,s.bolNo]:ref.key==='poNumber'?[s.poNumber,s.pickupNumber,s.deliveryNumber]:[]),
        ...(ref.key==='bolNumber'&&c.shipmentFiling?[c.shipmentReference]:[])];
      if(values.some(v=>norm(v)===ref.value)){
        if(c.shipmentAmbiguous||c.brokerIdentityConflict)return null;
        const knownDate=c.pickupDate||c.documentDate||c.deliveryDate;
        if(/^\d{4}-\d{2}-\d{2}$/.test(knownDate||'')&&Math.abs(Date.parse(knownDate)-Date.parse(proof.date))>30*86400000)return null;
        matching.set(c.id||c.loadNo,c);
      }
    }
  }
  if(matching.size!==1)return null;
  const candidate=[...matching.values()][0];
  if(['bol','pod'].includes(group.kind)){
    const exact=bolLoadMatch(result,candidates);
    if(!exact?.automatic||exact.loadNo!==candidate.loadNo)return null;
  }
  return {matched:true,automatic:true,requiresConfirmation:false,loadNo:candidate.loadNo,canonicalLoadId:candidate.id,
    broker:candidate.broker||'',source:'machine_verified_reference',candidates:[candidate],stopSequence:0,
    reason:'Verified document reference matches this folder.'};
}

// Confirm the current source projection actually contains the accepted values
// before any save or business-record writer consumes it.
export function automaticPayloadMatches(result,analysis,selectedType){
  const proof=result?.automaticReading,group=result?.documents?.find(g=>g.id===proof?.groupId),source=analysis?.fields?.readerSourceFieldsV110393;
  if(!proof?.ready||proof.revision!==result.reviewRevision||proof.filingType!==selectedType||!group
    ||source?.documentId!==result.documentId||source.reviewRevision!==proof.revision)return false;
  const keys={bolNumber:'bolNo',loadNumber:'loadNo',totalRate:'gross',invoiceNumber:'invoiceNo',receiptNumber:'receiptNo',invoiceDate:'documentDate',receiptDate:'documentDate',date:'documentDate'};
  const required=AUTOMATIC_REQUIRED[visualKindForCore(proof.kind)]||[];
  const receipt=proof.kind==='other_expense'||proof.kind==='fuel_receipt';
  if(receipt){
    for(const key of ['amountPaid','amountDue'])if(group.fields[key]?.correction?.origin!=='machine'&&analysis.fields[key]!=null)return false;
  }
  const checked=receipt?[...new Set([...required,...Object.keys(group.fields).filter(key=>group.fields[key].correction?.origin==='machine')])]:required;
  return checked.every(key=>{
    const field=group.fields[key],stored=source.fields[keys[key]||key];
    return field?.correction?.origin==='machine'&&stored?.status==='confirmed'&&stored.value===field.value
      &&stored.sourcePage?.originalHash===proof.originalHash&&analysis.fields[keys[key]||key]===field.value;
  });
}
