import {canonicalFuel, canonicalMileage, importDate, mileagePeriod, quarterPeriod} from './core.js';

const rows = v => Array.isArray(v) ? v.filter(Boolean) : [];
const str = v => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
const ref = v => str(v).toUpperCase();
const inAccount = (r, account) => !(r.workspaceId || r.accountId) || (r.workspaceId || r.accountId) === account;
const isTest = r => r.isTest === true || r.is_test === true || /^(?:RR-POD-LIVE-QA(?:-|$)|TEST[-_ ]|DEMO[-_ ])/i.test(str(r.loadNo || r.load_number || r.canonicalLoadNo));
const periodHit = (first, last, p) => Boolean(first || last) && (first || last) <= p.end && (last || first) >= p.start;
const date = (...v) => v.map(importDate).find(Boolean) || '';
const ids = d => [d.local_id, d.id, d.client_document_id, d.clientDocumentId, d.localDocumentId].map(str).filter(Boolean);
export function auditTruckKey(value) {
  const t = str(value).replace(/^(?:truck|tractor|unit)(?=\s|#|\d)\s*/i,'').replace(/^(?:#\s*|no\.?(?=\s|#|\d)\s*#?\s*)/i,'').trim().toUpperCase();
  return /^(?:UNKNOWN|N\/A|NONE|TBD|NOT SET|UNASSIGNED|NO TRUCK|-)$/.test(t) ? '' : t;
}
export const auditScopeKey = (truck, quarter, driverId) => JSON.stringify([auditTruckKey(truck),str(quarter),str(driverId)]);
export const emptyTruckAuditArchive = () => ({accountId:'',profileByTruck:{},factsByPeriod:{},reviewsByRange:{},assignments:{},evidence:[]});
const unitOf = v => auditTruckKey(v.truck || v.truckNumber || v.truckNo || v.unitNumber || v.vehicleNumber || v.unit_number);
const driverOf = v => str(v.assignedDriverId || v.driverId || v.driver_id);
const loadRef = v => ref(v.loadNo || v.canonicalLoadNo || v.load_number);
const linkRef = d => ref(d.canonicalLoadNo || d.load_no || d.loadNo || d.vaultLoadNo);
function documentKey(d) {
  const id = ids(d)[0];
  return id ? 'id:' + id : d.sha256 ? 'sha:' + d.sha256 : '';
}
function recordRows(business, state, account) {
  const native = rows(business.loads).filter(r => inAccount(r,account) && !isTest(r));
  const source = native.map(raw => ({raw, prefix:'roadready:', source:'RoadReady'}));
  const documents = new Set(native.map(r => str(r.sourceDocumentId)).filter(Boolean));
  // Archived guide projections also exist for loads outside the business ledger.
  // Referenced projections already represented by a ledger row are not a second load.
  const refs = new Set(native.map(loadRef).filter(Boolean));
  const nativeIds = new Set(native.map(r => str(r.id)).filter(Boolean));
  for (const [key, raw] of Object.entries(state.loadGuidesById || {})) {
    if (!raw || !loadRef(raw) || isTest(raw) || !inAccount(raw,account)) continue;
    if (refs.has(loadRef(raw)) || nativeIds.has(str(raw.loadId)) || documents.has(str(raw.sourceDocumentId))) continue;
    source.push({raw:{...raw,id:raw.id || key},prefix:'guide:',source:'RoadReady guide'});
  }
  return source;
}
function loggedUnits(state, loadCounts) {
  const active = state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  const books = {...state.teamLogbooksByDriverId,[active]:state}, matches = new Map();
  for (const [driverId,book] of Object.entries(books)) {
    if (!book) continue;
    const days = new Set([...Object.keys(book.formByDay || {}),...Object.keys(book.signatureByDay || {})]);
    for (const day of days) {
      const form = book.formByDay?.[day] || {}, frozen = book.signatureByDay?.[day]?.certificationContext?.form || {};
      const units = new Set([unitOf(form),unitOf(frozen)].filter(Boolean));
      if (units.size !== 1 || !importDate(day)) continue;
      const truck = [...units][0];
      const refs = [form.loadNo,form.shippingDocs,frozen.loadNo,frozen.shippingDocs,...rows(book.eventsByDay?.[day]).map(e=>e.loadNo)];
      for (const value of new Set(refs.map(ref))) {
        if (!value || loadCounts.get(value) !== 1) continue;
        const list = matches.get(value) || [];
        list.push({day,truck,driverId}); matches.set(value,list);
      }
    }
  }
  return matches;
}
function sameOriginal(a,b) {
  return (!a.sha256 || !b.sha256 || a.sha256 === b.sha256) && (a.sha256 && a.sha256 === b.sha256 || ids(a).some(id=>ids(b).includes(id)));
}
export function buildTruckAuditInventory({state={},business={},owner={},documents=[],archive=emptyTruckAuditArchive(),accountId='',truck='',driverId='',quarter,myLoad}={}) {
  const period = quarterPeriod(quarter), selected = auditTruckKey(truck);
  if (!accountId) { business={};owner={};state={};documents=[];myLoad=null; }
  if (archive.accountId !== accountId || !accountId) archive = emptyTruckAuditArchive();
  const scope = auditScopeKey(selected,quarter,driverId);
  const sources = recordRows(business,state,accountId);
  const localCounts = new Map();
  for (const {raw} of sources) localCounts.set(loadRef(raw),(localCounts.get(loadRef(raw)) || 0) + 1);
  const logBindings = loggedUnits(state,localCounts);
  const personalDriver = rows(state.teamDrivers).length > 1 ? '' : str(state.teamDrivers?.[0]?.id || state.activeDriverId || driverId);
  const nativeRefs = new Set(sources.map(v=>str(v.raw.myLoadSourceId || v.raw.myload_load_id)).filter(Boolean));
  // Never coalesce two systems on a human-readable broker reference alone.
  if (myLoad?.status === 'loaded') for (const raw of rows(myLoad.loads)) {
    if (!isTest(raw) && !nativeRefs.has(str(raw.id))) sources.push({raw,prefix:'myload:',source:'MyLoad'});
  }
  const prepared = sources.map(({raw,prefix,source}, index) => {
    const refNo = loadRef(raw), rawId = str(raw.id);
    const stable = rawId || (prefix !== 'myload:' && localCounts.get(refNo) === 1 ? 'ref/' + refNo : '');
    const id = prefix + (stable || 'unidentified/' + index);
    const pick = date(raw.pickup,raw.pickupDate,raw.bookedDate,raw.date), del = date(raw.delivery,raw.deliveryDate,raw.deliveredDate,raw.completedDate);
    const corruptRange = Boolean(pick && del && del < pick);
    const directTruck = unitOf(raw), explicitDriver = driverOf(raw);
    const approved = stable ? archive.assignments[id] : null;
    const log = (logBindings.get(refNo) || []).filter(x => pick && del && x.day >= pick && x.day <= del && (!explicitDriver || x.driverId === explicitDriver));
    const evidenceUnits = new Set(log.map(x=>x.truck)), evidenceDrivers = new Set(log.map(x=>x.driverId));
    const logTruck = prefix !== 'myload:' && evidenceUnits.size === 1 && evidenceDrivers.size === 1 ? log[0].truck : '';
    const unitConflict = evidenceUnits.size > 1 || Boolean(directTruck && logTruck && directTruck !== logTruck);
    const awaitingOwner = prefix === 'myload:' && raw.ownershipVerified !== true;
    const sourceTruck = unitConflict || awaitingOwner ? '' : directTruck || logTruck;
    const resolvedDriver = str(approved?.driverId) || explicitDriver || (logTruck && log[0].driverId) || (prefix !== 'myload:' ? personalDriver : '');
    const resolvedTruck = auditTruckKey(approved?.truck) || (resolvedDriver ? sourceTruck : '');
    return {id,rawId,loadNo:refNo,source,truck:resolvedTruck,driverId:resolvedDriver,pickup:pick,delivery:del,undated:corruptRange || !(pick || del),origin:str(raw.origin || raw.pickupAddress),destination:str(raw.destination || raw.deliveryAddress),broker:str(raw.broker || raw.broker_name),documents:source === 'MyLoad' ? rows(raw.documents) : [],assignable:Boolean(stable),assignmentNeeded:!resolvedTruck || awaitingOwner && !approved,assignmentSource:approved ? 'Owner-reviewed assignment' : logTruck && !directTruck ? 'Dated log and load reference' : sourceTruck ? 'Saved unit' : '',sourceDocumentIds:[str(raw.sourceDocumentId),...rows(raw.documents?.documentIds).map(str)],unitConflict};
  });
  const byId = new Map(), byRef = new Map(), byDocument = new Map();
  for (const row of prepared.filter(v => v.source !== 'MyLoad')) {
    for (const docId of new Set(row.sourceDocumentIds.filter(Boolean))) { const matches=byDocument.get(docId)||[]; matches.push(row); byDocument.set(docId,matches); }
    if (row.rawId) {const matching = byId.get(row.rawId) || []; matching.push(row); byId.set(row.rawId,matching);}
    if (row.loadNo) {const matching = byRef.get(row.loadNo) || [];matching.push(row);byRef.set(row.loadNo,matching);}
  }
  const docs = [...rows(documents),...rows(business.documents)].filter(d=>inAccount(d,accountId) && !d.truckAuditEvidence);
  for (const doc of docs) {
    if (doc.status === 'deleted' || doc.folderScanReview?.folderId || doc.extracted?.folderScanReview?.folderId || !documentKey(doc)) continue;
    const linked = str(doc.folderScanFiling?.folderLoadId || doc.extracted?.folderScanFiling?.folderLoadId || doc.loadId || doc.load_id);
    const sourceMatches = [...new Set(ids(doc).flatMap(id=>byDocument.get(id)||[]))];
    const matches = linked ? byId.get(linked) : sourceMatches.length ? sourceMatches : byRef.get(linkRef(doc));
    if (matches?.length !== 1) continue;
    const list = matches[0].documents;
    const same = list.findIndex(other => sameOriginal(other,doc));
    if (same < 0) list.push(doc);
    else if (!list[same].client_document_id && doc.client_document_id) list[same]=doc;
  }
  for (const row of prepared) row.documentCount=row.documents.length;
  const allLoads = prepared.filter(r => !driverId || !r.driverId || r.driverId === driverId);
  const periodRows = allLoads.filter(r=>!r.undated && periodHit(r.pickup,r.delivery,period));
  const usable = r=>!r.assignmentNeeded && (!selected || r.truck===selected);
  const forAccount=values=>rows(values).filter(r=>inAccount(r,accountId));
  const fuelAll = canonicalFuel({fuelImports:forAccount(owner.fuelImports)},{fuel:forAccount(business.fuel)}).rows;
  const milesAll = canonicalMileage({mileageImports:forAccount(owner.mileageImports)}).rows;
  const fuel = fuelAll.filter(r=>selected && unitOf(r)===selected && periodHit(importDate(r.date),'',period));
  const mileage = milesAll.filter(r=>{
    const {start,end}=mileagePeriod(r);
    return selected && unitOf(r)===selected && periodHit(start,end,period);
  });
  const trucks = new Set([selected,unitOf(state.driver || {}),auditTruckKey(state.currentTruck),unitOf(state.driverProfile || {}),...prepared.map(r=>r.truck),...fuelAll.map(unitOf),...milesAll.map(unitOf),...Object.values(archive.profileByTruck).map(p=>auditTruckKey(p.truck))].filter(Boolean));
  const sourceNotes = ['RoadReady uses the records available on this device. A listed document still needs an accessible original.'];
  if (myLoad?.message) sourceNotes.push(myLoad.message);
  if (!myLoad) sourceNotes.push('MyLoad has not been checked in this view.');
  const ruleEvidence=Object.values(archive.reviewsByRange?.[scope] || {});
  const partial=(ruleId, start, end, sourceRef, note)=>{
    if (accountId && selected && sourceRef && start && end && periodHit(start,end,period)) {
      ruleEvidence.push({ruleId,driverId,truck:selected,carrierId:accountId,periodStart:start,periodEnd:end,status:'partial',sourceRef,note});
    }
  };
  for (const load of periodRows.filter(usable)) {
    for (const doc of load.documents) {
      const kind=str(doc.document_type || doc.type || doc.kind || doc.extracted?.type).toLowerCase();
      if (['bol','bill_of_lading','rate_confirmation','ratecon','carrier_settlement','dispatch','pod'].includes(kind)) {
        partial('dot-support',load.pickup || load.delivery,load.delivery || load.pickup,load.id+'/'+documentKey(doc),'Linked trip document on file.');
      }
    }
  }
  for (const row of mileage) {
    const range=mileagePeriod(row);
    const source=str(row.sourceDocumentId || row.documentId || row.id);
    partial('ifta-distance',range.start,range.end,source,'Gateway distance entry on file. Check underlying trips.');
    partial('irp-totals',range.start,range.end,source,'Vehicle distance on file. Fleet and reporting-period coverage require review.');
  }
  for (const row of fuel) partial('ifta-fuel',importDate(row.date),importDate(row.date),str(row.sourceDocumentId || row.documentId || row.id),'Fuel entry on file. Check tax evidence and completeness.');
  const activeDriver=state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  const book=driverId===activeDriver ? state : state.teamLogbooksByDriverId?.[driverId];
  for (const day of new Set([...Object.keys(book?.formByDay || {}),...Object.keys(book?.signatureByDay || {})])) {
    const units=new Set([unitOf(book.formByDay?.[day] || {}),unitOf(book.signatureByDay?.[day]?.certificationContext?.form || {})].filter(Boolean));
    if (units.size===1 && units.has(selected) && rows(book.eventsByDay?.[day]).length) partial('dot-rods',importDate(day),importDate(day),'log:'+driverId+':'+day,'Saved duty entries for this truck. Review daily certification and coverage.');
  }
  return {trucks:[...trucks].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})),loads:periodRows.filter(usable),unassigned:periodRows.filter(r=>r.assignmentNeeded),undated:allLoads.filter(r=>r.undated && (r.assignmentNeeded || usable(r))),allLoads,fuel,mileage,sourceNotes,profile:archive.profileByTruck[scope]?.profile || {},reviews:archive.factsByPeriod[scope] || {},evidence:archive.evidence.filter(row=>auditScopeKey(row.truck,row.quarter,row.driverId)===scope),ruleEvidence};
}
