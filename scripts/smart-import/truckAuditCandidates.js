import {auditTruckKey} from './truckAuditInventory.js';
import {importDate} from './core.js';
const clean = value=>String(value ?? '').trim();
const kind = doc=>clean(doc.vaultType || doc.type || doc.kind || doc.document_type).toLowerCase();
const key = doc=>doc.source==='MyLoad' ? 'myload:'+doc.id : clean(doc.client_document_id || doc.clientDocumentId || doc.local_id || doc.id);
const ids = doc=>[doc.local_id,doc.client_document_id,doc.clientDocumentId,doc.id].filter(Boolean);

const walletSlots = [
  ['truck_registration','irp-cab','Truck registration'],
  ['irp_cab_card','irp-cab','IRP cab card'],
  ['truck_annual_inspection','dot-inspection','Truck annual inspection'],
];
function unitOfRecord(row) {
  const units=[row.unit,row.truck,row.unitNumber,row.truckNo,row.truckNumber].map(auditTruckKey).filter(Boolean);
  return new Set(units).size===1 ? units[0] : '';
}
const scoped = (row,accountId)=>!(row.workspaceId || row.accountId) || (row.workspaceId || row.accountId)===accountId;
const isTrailer = row=>Boolean(row.trailer || row.trailerNumber || /^trailer$/i.test(clean(row.assetType || row.equipmentType || row.vehicleType)));
function expiry(row) {
  const day=importDate(row.expiresOn || row.expirationDate); if(day)return day;
  if(/^\d{4}-(0[1-9]|1[0-2])$/.test(row.expiresMonth || '')){
    const [y,m]=row.expiresMonth.split('-').map(Number);
    return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
  }
  return '';
}
function walletBytes(row) {
  const raw=row.attachmentDataUrl || row.photoDataUrl;
  const header=typeof raw==='string' && raw.slice(0,65).match(/^data:(application\/pdf|image\/(?:png|jpeg|webp));base64,/i);
  return header && raw.length>header[0].length ? {raw,mime:header[1],offset:header[0].length} : null;
}
export function walletCandidateFile(candidate) {
  const bytes=walletBytes(candidate.walletRecord || {});
  if(!bytes)throw Error('Open Truck Wallet to check the saved original.');
  const part=bytes.raw.slice(bytes.offset);
  if(part.length>70*1024*1024)throw Error('Use the original file in Truck Wallet.');
  let decoded;
  try {decoded=atob(part);} catch {throw Error('Open Truck Wallet to check this original.');}
  if(!decoded.length)throw Error('The saved original has no readable bytes.');
  const storedSize=Number(candidate.walletRecord?.attachmentSize);
  if(storedSize>0 && decoded.length!==storedSize)throw Error('The wallet attachment differs from its saved file size.');
  return new File([Uint8Array.from(decoded,c=>c.charCodeAt(0))],candidate.name,{type:bytes.mime});
}
function includeTruckFiles(result,{wallet={},business={},truck,accountId,period,documents}) {
  const unit=auditTruckKey(truck);
  if(!unit || !accountId || !period?.start || !period?.end)return;
  function item(rule) {return result[rule] ||= {detail:'',originals:[],walletNotes:[]};}
  function note(rule,msg) {const found=item(rule);found.walletNotes ||= [];if(!found.walletNotes.includes(msg))found.walletNotes.push(msg);}
  for(const [slot,rule,label] of walletSlots){
    const current=wallet.documents?.[slot];
    if(!current || !scoped(current,accountId))continue;
    const versions=[current,...(Array.isArray(current.previousVersions)?current.previousVersions:[])];
    versions.forEach((record,index)=>{
      if(!record || !scoped(record,accountId) || record.present===false || isTrailer(record))return;
      const actual=unitOfRecord(record), start=importDate(record.inspectionDate || record.effectiveDate || record.issuedOn), end=expiry(record);
      if(actual && actual!==unit)return;
      if(!actual){if(start || end || walletBytes(record) || record.present)note(rule,label+' in Truck Wallet has no confirmed unit. Check its vehicle before use.');return;}
      if(end && end<period.start){note(rule,label+' for unit '+unit+' expired '+end+', before this quarter. Check Truck Wallet for a renewal.');return;}
      if(start && start>period.end)return;
      const evidence=walletBytes(record);
      const dates=[start && 'dated '+start,end && 'expires '+end].filter(Boolean).join(' · ') || 'coverage dates need review';
      note(rule,label+' for unit '+unit+' · '+dates+(evidence ? '.' : '. Check the original in Truck Wallet.'));
      if(!evidence)return;
      const id='wallet:'+slot+':'+index, name=clean(record.attachmentName || record.photoName) || label+(evidence.mime==='application/pdf'?'.pdf':'.'+evidence.mime.split('/')[1]);
      item(rule).originals.push({id,name:label+' · '+name,document:{source:'Wallet',id,walletSlot:slot,name,walletRecord:record}});
    });
  }
  const dated=(business.maintenance || []).filter(row=>{
    if(!row || !scoped(row,accountId) || isTrailer(row))return false;
    const day=importDate(row.serviceDate || row.date || row.document_date);
    return day && day>=period.start && day<=period.end;
  });
  if(dated.some(row=>!unitOfRecord(row)))item('dot-maintenance').attributionNote='RoadReady has service records in this period with an unconfirmed unit. Check the source paperwork before attributing work to this truck.';
  const jobs=dated.filter(row=>unitOfRecord(row)===unit);
  if(jobs.length){
    const found=item('dot-maintenance');
    found.detail=jobs.length+' dated maintenance '+(jobs.length===1?'record':'records')+' explicitly linked to unit '+unit+'. Check the service history and due dates.';
    const links=new Set(jobs.flatMap(job=>[job.sourceDocumentId,job.documentId,job.receiptId,job.localDocumentId].filter(Boolean)));
    for(const doc of documents.filter(doc=>scoped(doc,accountId) && ids(doc).some(id=>links.has(id)) && (doc.client_document_id || doc.clientDocumentId))){
      const id=key(doc);
      if(!found.originals.some(row=>row.id===id))found.originals.push({id,document:doc,name:doc.original_file_name || doc.title || 'Service original'});
    }
  }
}

export function auditCandidates({inventory,documents,distance,wallet,business,truck,accountId,period}) {
  const result={};
  const add=(id,detail,files=[])=>{
    const originals=new Map();
    for(const doc of files) if(key(doc) && (doc.source==='MyLoad' || doc.client_document_id || doc.clientDocumentId))originals.set(key(doc),doc);
    result[id]={detail,originals:[...originals].map(([id,document])=>({id,document,name:document.original_file_name || document.name || document.title || document.type || 'Original'}))};
  };
  const originals=inventory.loads.flatMap(load=>load.documents);
  const tripPapers=originals.filter(doc=>/^(bol|pod|bill_of_lading|proof_of_delivery|rate_confirmation|ratecon|dispatch|load_confirmation)$/.test(kind(doc)));
  const fuelIds=new Set(inventory.fuel.flatMap(row=>[row.sourceDocumentId,row.documentId,row.receiptId].filter(Boolean)));
  const fuelDocs=documents.filter(doc=>ids(doc).some(id=>fuelIds.has(id)));
  const mileIds=new Set(inventory.mileage.flatMap(row=>[row.sourceDocumentId,row.documentId].filter(Boolean)));
  const mileDocs=documents.filter(doc=>ids(doc).some(id=>mileIds.has(id)));
  if(inventory.loads.length || tripPapers.length) add('dot-support',inventory.loads.length+' truck loads and '+tripPapers.length+' linked freight documents to check.',tripPapers);
  if(inventory.mileage.length) {
    add('irp-totals',inventory.mileage.length+' imported state-mile rows to check against monthly totals.',mileDocs);
    add('irp-trips','State-mile rows are available. Check whether the original contains dated trip detail.',mileDocs);
    add('ifta-distance','State-mile rows are available. Check the underlying distance evidence and full-period coverage.',mileDocs);
  }
  if(inventory.fuel.length) add('ifta-fuel',inventory.fuel.length+' recorded fuel transactions on this truck in the quarter.',fuelDocs);
  if(distance.days.length) add('dot-rods',distance.days.length+' saved days identify this driver and unit. Review dates, duty records and certifications.');
  includeTruckFiles(result,{wallet,business,truck,accountId,period,documents});
  return result;
}
