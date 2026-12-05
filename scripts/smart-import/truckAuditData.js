'use client';

import {auditScopeKey, auditTruckKey, emptyTruckAuditArchive} from './truckAuditInventory.js';
import {importDate, quarterPeriod} from './core.js';
export {buildTruckAuditInventory} from './truckAuditInventory.js';

export const TRUCK_AUDIT_EVENT = 'road-ready-truck-audit-updated';
export function auditAccountId() {
  if (typeof window === 'undefined') return '';
  try { return window.localStorage.getItem('owner-op-account-data-owner-v1') || ''; } catch { return ''; }
}
function assertOwner(accountId, deps) {
  if (!accountId || (deps?.account || auditAccountId)() !== accountId) throw Error('Open this RoadReady account before saving or viewing audit records.');
}
async function database(deps) {
  const db = deps?.db || (await import('../../../../lib/local-db/dexie.js')).getOwnerOpDb();
  if (!db) throw Error('The device archive is unavailable. Open RoadReady on a device with storage access.');
  return db;
}
const key = (accountId, kind, ...parts) => ['rr-truck-audit-v1',accountId,kind,...parts].map(encodeURIComponent).join(':');
const recent = (a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
function notify(deps) {
  if (deps?.notify) deps.notify();
  else if (typeof window !== 'undefined') window.dispatchEvent(new Event(TRUCK_AUDIT_EVENT));
}
function scopeOf(input, requireRule=false) {
  const truck = auditTruckKey(input.truck), driverId = String(input.driverId || '').trim(), quarter = input.quarter;
  const {start,end}=quarterPeriod(quarter);
  if (!truck || !driverId) throw Error('Select the truck and driver first.');
  const ruleId = String(input.ruleId || '').trim();
  if (requireRule && !/^[a-z][a-z0-9-]{1,100}$/.test(ruleId)) throw Error('Select the requirement to file this record.');
  return {truck,quarter,driverId,ruleId,periodStart:start,periodEnd:end};
}
export async function readTruckAuditArchive({accountId},deps) {
  if (!accountId) return emptyTruckAuditArchive();
  assertOwner(accountId,deps);
  const db = await database(deps), prefix=key(accountId,'link')+':';
  const links = await db.document_links_local.where('local_id').startsWith(prefix).toArray();
  // These explicitly scoped links are included in RoadReady's existing account
  // archive. They never refer to, or enqueue a change to, a duty event/log day.
  const archive = {...emptyTruckAuditArchive(),accountId};
  const records = links.map(l=>l.truckAudit).filter(r=>r?.accountId === accountId).sort(recent);
  const evidence=records.filter(row=>row.kind==='evidence');
  const originalIds=[...new Set(evidence.map(row=>'blob-'+row.originalId))];
  // The primary-key query never loads document bytes to populate the checklist.
  const localSources = new Set(originalIds.length ? await db.document_blobs.where('local_blob_id').anyOf(originalIds).primaryKeys() : []);
  const damaged = new Set(records.filter(row=>row.kind==='integrity').map(row=>row.originalId));
  const available = new Set(evidence.filter(row=>localSources.has('blob-'+row.originalId) && !damaged.has(row.originalId)).map(row=>row.id));
  for (const record of records) {
    let r=record;
    if (r.kind==='review' && r.status==='verified' && !available.has(r.sourceRef)) r={...r,status:'partial',note:[r.note,'Original needs verification on this device. Open it to check the saved copy.'].filter(Boolean).join(' ')};

    const scope = auditScopeKey(r.truck,r.quarter,r.driverId);
    if (r.kind==='profile') archive.profileByTruck[scope]=r;
    else if (r.kind==='assignment') archive.assignments[r.loadId]=r;
    else if (r.kind==='review') {
      (archive.factsByPeriod[scope] ||= {})[r.ruleId]=r;
      (archive.reviewsByRange[scope] ||= {})[JSON.stringify([r.ruleId,r.periodStart,r.periodEnd])]=r;
    }
    else if (r.kind==='evidence') archive.evidence.push(r);
  }
  assertOwner(accountId,deps);
  return archive;
}
function makeLink(r) {
  return {local_id:r.id,driver_id:r.driverId,link_type:'truck_audit_'+r.kind,document_id:r.originalId || r.sourceRef || null,truckAudit:r,created_at:r.createdAt,updated_at:r.createdAt};
}
async function appendRecord(input,details,deps) {
  assertOwner(input.accountId,deps);
  const db=await database(deps), data={...details,accountId:input.accountId,id:key(input.accountId,'link',details.kind,crypto.randomUUID()),createdAt:new Date().toISOString()};
  assertOwner(input.accountId,deps);
  await db.document_links_local.add(makeLink(data)); assertOwner(input.accountId,deps); notify(deps); return data;
}
export async function saveTruckAuditProfile(input,deps) {
  const scope=scopeOf(input);
  if (!input.profile || typeof input.profile !== 'object' || Array.isArray(input.profile)) throw Error('The audit profile is invalid.');
  return appendRecord(input,{kind:'profile',...scope,profile:{...input.profile}},deps);
}
export async function assignTruckAuditLoad(input,deps) {
  const truck=auditTruckKey(input.truck), driverId=String(input.driverId || '').trim(), loadId=String(input.loadId || '');
  if (!truck || !driverId || !/^(?:myload|roadready|guide):.+/.test(loadId) || loadId.includes(':unidentified/')) throw Error('Select a saved load, a driver and a truck.');
  return appendRecord(input,{kind:'assignment',truck,driverId,loadId},deps);
}
async function obtainFile(input,deps) {
  const doc=input.document;
  if (!doc) return input.file;
  if (doc.workspaceId && doc.workspaceId !== input.accountId || doc.accountId && doc.accountId !== input.accountId) throw Error('This original belongs to another account.');
  const clientId=doc.client_document_id || doc.clientDocumentId;
  if (!clientId) throw Error('Open the original in Documents and add its saved file.');
  const db=await database(deps);
  let blob=(await db.document_blobs.where('client_document_id').equals(clientId).first())?.blob;
  if (!blob) {
    assertOwner(input.accountId,deps);
    const restore = deps?.cloudOriginal || (await import('../../../../lib/owner-op-cloud/documentOriginal.js')).readCurrentAccountOriginal;
    blob=(await restore(clientId))?.blob;
  }
  assertOwner(input.accountId,deps);
  if (!blob) throw Error('Could not retrieve this original. Check its saved or cloud copy.');
  if (doc.sha256 && await hash(await blob.arrayBuffer()) !== doc.sha256.toLowerCase()) throw Error('This original differs from the saved fingerprint.');
  return new File([blob],doc.original_file_name || doc.fileName || doc.title || 'Source original',{type:blob.type || doc.mime_type});
}
export async function saveTruckAuditEvidence(input,deps) {
  assertOwner(input.accountId,deps);
  const scope=scopeOf(input,true), file=await obtainFile(input,deps);
  if (!file?.size || file.size>50*1024*1024 || typeof file.arrayBuffer!=='function') throw Error('Choose an original file up to 50 MB.');
  const first=importDate(input.periodStart || scope.periodStart), last=importDate(input.periodEnd || scope.periodEnd);
  if (!first || !last || first>last || first<scope.periodStart || last>scope.periodEnd) throw Error('Choose evidence dates inside the selected quarter.');
  const digest=await hash(await file.arrayBuffer()), now=new Date().toISOString(), accountId=input.accountId;
  const originalId=key(accountId,'source',digest);
  const id=key(accountId,'link','evidence',scope.truck,scope.driverId,scope.quarter,scope.ruleId,first,last,digest);
  const name=String(file.name || 'Original file').slice(0,240), mime=String(file.type || 'application/octet-stream');
  const record={...scope,periodStart:first,periodEnd:last,id,kind:'evidence',accountId,originalId,sourceRef:id,name,mime,sha256:digest,bytes:file.size,createdAt:now};
  const db=await database(deps);
  const retained=await db.transaction('rw',db.documents_local,db.document_blobs,db.document_links_local,async()=>{
    assertOwner(accountId,deps);
    const meta=await db.documents_local.get(originalId);
    if (meta && (meta.sha256 !== digest || meta.file_size_bytes !== file.size)) throw Error('Conflicting source metadata. Review this file before saving.');
    if (!meta) await db.documents_local.add({local_id:originalId,client_document_id:originalId,truckAuditEvidence:true,workspaceId:accountId,type:'audit_evidence',document_type:'audit_evidence',title:name,original_file_name:name,mime_type:mime,file_size_bytes:file.size,sha256:digest,status:'saved',sync_state:'local_only',created_at:now,updated_at:now});
    const blobKey='blob-'+originalId, existing=await db.document_blobs.get(blobKey);
    if (!existing) await db.document_blobs.add({local_blob_id:blobKey,client_document_id:originalId,blob:file,sha256:digest,created_at:now});
    else if (existing.blob?.size!==file.size || existing.sha256!==digest) throw Error('The stored source differs. Check the original before saving.');
    const old=await db.document_links_local.get(id);
    if (old) return old.truckAudit;
    await db.document_links_local.add(makeLink(record));
    return record;
  });
  await readEvidenceBlob(accountId,retained,deps);
  notify(deps); return retained;
}
export const linkTruckAuditEvidence=saveTruckAuditEvidence;
async function evidenceLink(accountId,id,deps) {
  assertOwner(accountId,deps);
  if (typeof id!=='string' || !id.startsWith(key(accountId,'link','evidence')+':')) throw Error('Choose a source original from this audit.');
  const db=await database(deps), entry=(await db.document_links_local.get(id))?.truckAudit;
  if (!entry || entry.accountId!==accountId || entry.kind!=='evidence') throw Error('The selected audit original is unavailable.');
  return entry;
}
async function readEvidenceBlob(accountId,entry,deps) {
  assertOwner(accountId,deps);
  const db=await database(deps);
  let blob=(await db.document_blobs.get('blob-'+entry.originalId))?.blob;
  if (!blob) {
    const restore = deps?.cloudOriginal || (await import('../../../../lib/owner-op-cloud/documentOriginal.js')).readCurrentAccountOriginal;
    blob=(await restore(entry.originalId))?.blob;
    if (!blob || blob.size!==entry.bytes || await hash(await blob.arrayBuffer())!==entry.sha256) throw Error('This original is unavailable or differs from its recorded fingerprint.');
    assertOwner(accountId,deps);
    await db.transaction('rw',db.document_blobs,async()=>{
      assertOwner(accountId,deps);
      const id='blob-'+entry.originalId;
      if (!await db.document_blobs.get(id)) await db.document_blobs.add({local_blob_id:id,client_document_id:entry.originalId,blob,sha256:entry.sha256,created_at:entry.createdAt});
    });
    notify(deps);
  } else if (blob.size!==entry.bytes || await hash(await blob.arrayBuffer())!==entry.sha256) {
    assertOwner(accountId,deps);
    const id=key(accountId,'link','integrity',entry.sha256);
    await db.transaction('rw',db.document_links_local,async()=>{
      if (!await db.document_links_local.get(id)) await db.document_links_local.add(makeLink({id,accountId,kind:'integrity',originalId:entry.originalId,createdAt:new Date().toISOString()}));
    });
    notify(deps);
    throw Error('This original differs from its recorded fingerprint. Restore the verified original before confirming coverage.');
  }
  assertOwner(accountId,deps);
  const integrityId=key(accountId,'link','integrity',entry.sha256);
  if (await db.document_links_local.get(integrityId)) {
    assertOwner(accountId,deps);
    await db.document_links_local.delete(integrityId);
    notify(deps);
  }
  return blob;
}
export async function openTruckAuditEvidence({accountId,id},deps) {
  assertOwner(accountId,deps);
  const win=typeof window!=='undefined'?window.open('','_blank'):null;
  if (win) win.opener=null;
  try {
    const entry=await evidenceLink(accountId,id,deps), blob=await readEvidenceBlob(accountId,entry,deps);
    if (!win && typeof window==='undefined') return blob;
    const safe=['application/pdf','image/png','image/jpeg','image/webp','text/plain'].includes(blob.type);
    const url=URL.createObjectURL(blob.slice(0,blob.size,safe?blob.type:'application/octet-stream'));
    if (safe && win) win.location.replace(url);
    else {
      win?.close();
      const a=window.document.createElement('a'); a.href=url; a.download=entry.name;
      window.document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(()=>URL.revokeObjectURL(url),120000);
    return {ok:true};
  } catch (err) { win?.close(); throw err; }
}
export async function saveTruckAuditReview(input,deps) {
  const scope=scopeOf(input,true), review=input.review || {}, accountId=input.accountId;
  if (!['verified','missing','partial'].includes(review.status)) throw Error('Choose a review result.');
  const start=importDate(review.periodStart), end=importDate(review.periodEnd);
  if (!start || !end || start>end || start<scope.periodStart || end>scope.periodEnd) throw Error('Select the dates actually checked inside this quarter.');
  let proof;
  if (review.sourceRef) {
    proof=await evidenceLink(accountId,review.sourceRef,deps);
    if (auditScopeKey(proof.truck,proof.quarter,proof.driverId)!==auditScopeKey(scope.truck,scope.quarter,scope.driverId) || proof.ruleId!==scope.ruleId) throw Error('This source belongs to another review.');
  }
  if (review.status==='verified') {
    if (!proof) throw Error('Attach and check an original before verifying this requirement.');
    if (start<proof.periodStart || end>proof.periodEnd) throw Error('The verified dates extend beyond the selected source filing.');
    await readEvidenceBlob(accountId,proof,deps);
  }
  return appendRecord(input,{kind:'review',...scope,periodStart:start,periodEnd:end,status:review.status,sourceRef:proof?.id || '',note:String(review.note || '').trim().slice(0,2000)},deps);
}
