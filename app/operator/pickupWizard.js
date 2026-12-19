import {pickupMailMaxBytes,pickupMailMaxFiles} from '../../supabase/functions/rr-pickup-packet/message.js';
import {isArrivalPhoto} from './arrivalTemperature.js';

export const pickupKinds={bol:'BOL',cargo:'Cargo',seal:'Seal'};

export function pickupFiles(loadId,rows) {
  const unique=new Map();
  for (const doc of rows) {
    if (!doc?.id || doc.load_id!==loadId || doc.is_ready===false) continue;
    const kind=doc.attachment_kind || doc.kind;
    if (!Object.hasOwn(pickupKinds,kind) || doc.kind!==(kind==='bol'?'bol':'supporting')) continue;
    unique.set(doc.id,{...doc,attachment_kind:kind});
  }
  return [...unique.values()];
}

// The server groups in this same stable order. Only the current group's
// original bytes are loaded for each send, regardless of the pickup size.
export function pickupParts(files,maxBytes=pickupMailMaxBytes) {
  const groups=[];
  let bytes=0;
  for (const file of files) {
    const size=Number(file.byte_size || 0);
    if (!groups.length || groups.at(-1).length>=pickupMailMaxFiles || bytes+size>maxBytes) {
      groups.push([]);
      bytes=0;
    }
    groups.at(-1).push(file);
    bytes+=size;
  }
  return groups;
}

const validId=id=>typeof id==='string' && !!id.trim();
// Keep logical IDs on the phone (including upload dependencies). Only an
// acknowledged upload can identify its original in a server-side manifest.
function originalId(doc) {
  if (doc.pendingSync || doc.localOnly || doc.is_ready===false) return null;
  if (doc.serverId!=null) {
    if (!validId(doc.serverId) || (doc.documentRequestId && doc.serverId!==doc.id)) return null;
    return doc.serverId;
  }
  return doc.localId || doc.workflowRequestId ? null : doc.id;
}

function indexPickupIds(files) {
  const index=new Map();
  for (const doc of files) {
    for (const id of new Set([doc.id,originalId(doc)])) {
      if (validId(id)) index.set(id,index.has(id)?null:doc);
    }
  }
  return index;
}

export function pickupBatchIssue(files){
  return files.length>pickupMailMaxFiles||files.reduce((sum,d)=>sum+Number(d.byte_size||0),0)>pickupMailMaxBytes
    ? 'One email can hold up to 25 files (including the BOL) and 18 MB total. Remove photos from the email selection to fit. They stay on the load.' : '';
}

export function selectedPacket(docs,excluded,lockedIds=null,existing=!!lockedIds) {
  const byId=lockedIds && indexPickupIds(docs);
  const selected=lockedIds ? (Array.isArray(lockedIds)?lockedIds:[]).map(id=>byId.get(id)).filter(doc=>{
    if (!doc || byId.get(doc.id)!==doc) return false;
    const server=originalId(doc);
    return !server || byId.get(server)===doc;
  }) : docs.filter(d=>!isArrivalPhoto(d)&&!excluded.has(d.id));
  const seen=new Set();
  const ordered=lockedIds ? selected : ['bol','cargo','seal'].flatMap(kind=>
    selected.filter(d=>(d.attachment_kind || d.kind)===kind));
  const files=ordered.filter(d=>{
    const key=d.sha256 || d.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const bytes=files.reduce((n,d)=>n+Number(d.byte_size||0),0);
  const hasBol=files.some(d=>d.kind==='bol');
  const issue=lockedIds && (!Array.isArray(lockedIds) || files.length!==lockedIds.length) ? 'Original pickup files changed. Check with dispatch.' :
    !hasBol ? 'Select a BOL to email the broker.' : existing?'':pickupBatchIssue(files);
  return {files,hasBol,bytes,issue,parts:issue?0:pickupParts(files).length,duplicates:selected.length-files.length};
}

// Original document bytes live in the existing scoped durable document store.
// Retain only the driver's selections across closing/reopening the app.
export function pickupDraft(key) {
  for(const name of ['localStorage','sessionStorage']){
    try {
      const draft=JSON.parse(globalThis[name]?.getItem(key));
      if (draft && draft.version===2 && [2,3,4].includes(draft.step) && Array.isArray(draft.exclude)) return draft;
    } catch {}
  }
  return {step:2,exclude:[]};
}

export function rememberPickup(key,step,exclude,reviewKey='') {
  const value=step?JSON.stringify({version:2,step,exclude:[...exclude],...(reviewKey?{reviewKey}:{})}):null;
  for(const name of ['localStorage','sessionStorage']){
    try {
      if (!step) globalThis[name]?.removeItem(key);
      else globalThis[name]?.setItem(key,value);
    } catch {}
  }
}

export async function pickupMailStatus(client,loadId,stopKey) {
  try {
    const {data,error}=await client.rpc('rr_pickup_mail_status',{p_load_id:loadId,p_stop_key:stopKey});
    if (!error && data?.status) return data;
  } catch {}
  return {status:'unknown'};
}

function sameSelection(ids,reviewed) {
  return Array.isArray(ids) && ids.length===reviewed.length && ids.every((id,i)=>id===reviewed[i]);
}

// Receipt IDs are scoped to the current load and stop. A synced scan can
// retain its phone ID in the queue while the receipt uses the server ID.
export function pickupReceiptCoverage(files,mail) {
  if (!['accepted','queued'].includes(mail?.status)) return {complete:false,uncovered:[]};
  const ids=Array.isArray(mail.documentIds)?mail.documentIds:[];
  const aliases=mail.serverDocumentIds;
  const invalid={complete:false,uncovered:files};
  if (!ids.length || !ids.every(validId) || (aliases!=null &&
      (!Array.isArray(aliases) || aliases.length!==ids.length || !aliases.every(validId)))) return invalid;
  // Only a single manual or legacy document can be acknowledged without
  // counters. A current server receipt must account for every email part.
  const external=['manual','legacy'].includes(mail.source);
  if (mail.status==='accepted') {
    if (external && ids.length!==1) return invalid;
    const bare=external && mail.parts==null && mail.sentParts==null;
    if (!bare && (!Number.isSafeInteger(mail.parts) || mail.parts<Math.ceil(ids.length/pickupMailMaxFiles) ||
        mail.sentParts!==mail.parts)) return invalid;
    if (mail.count!=null && mail.count!==ids.length) return invalid;
  }
  const slots=indexPickupIds(ids.map((id,i)=>({id,serverId:aliases?.[i]})));
  if ([...slots.values()].includes(null)) return invalid;
  const seen=new Set(),uncovered=[];
  let bytes=0;
  for (const doc of files) {
    const server=originalId(doc);
    const slot=slots.get(doc.id) || slots.get(server);
    if (!slot) {uncovered.push(doc);continue;}
    // One receipt row cannot certify two originals or a different server
    // version of the same phone file.
    if (seen.has(slot) || (server && doc.serverId && slot.serverId && slot.serverId!==server) ||
        (server && slots.has(server) && slots.get(server)!==slot)) return invalid;
    seen.add(slot);
    bytes+=Number(doc.byte_size||0);
  }
  if (mail.status==='accepted' && !external && bytes>mail.parts*pickupMailMaxBytes) return invalid;
  return {complete:files.length>0 && !uncovered.length,uncovered};
}

function samePickupRoute(review,current) {
  return current.recipient===review.recipient && current.cc===review.cc &&
    (current.loadNumber==null || current.loadNumber===review.loadNumber) &&
    (current.awaitBrokerOk==null || current.awaitBrokerOk===review.awaitBrokerOk);
}

// A saved request owns its queue state. Only a complete, same-route receipt
// retaining the acknowledged originals can extend a confirmed selection.
export function preferPickupReceipt(saved,current) {
  if (!saved) return current;
  // A failed refresh cannot undo a send, but an explicit dispute from
  // the server must block completion even if the phone has an old receipt.
  if (saved.status==='accepted' && current?.status==='review') return current;
  // Clearance can become mandatory after submission. Keep the receipt
  // while honoring the stricter rule until the driver records approval.
  if (saved.status==='accepted' && current?.awaitBrokerOk===true && !saved.awaitBrokerOk)
    saved={...saved,awaitBrokerOk:true};
  if (saved.awaitBrokerOk===true && current?.status==='accepted' && current.awaitBrokerOk==null)
    current={...current,awaitBrokerOk:true};
  if (saved.status!=='accepted' || current?.status!=='accepted' || !samePickupRoute(saved,current) ||
      !Array.isArray(current.documentIds) || !current.documentIds.length) return saved;
  const previous=Array.isArray(saved.documentIds)?saved.documentIds:[];
  const files=previous.length ? previous.map((id,i)=>({id,serverId:saved.serverDocumentIds?.[i]}))
    : current.documentIds.map(id=>({id}));
  return pickupReceiptCoverage(files,current).complete ? current : saved;
}

// A receipt remains saved for its original submission. Never use it to
// finish a different route or to initiate a replacement email on refresh.
export function reconcilePickupMail(previous,queued,server){
  const prior=previous?.status==='accepted'?previous:null;
  const local=preferPickupReceipt(prior,queued);
  if(server?.status==='review')return server;
  if (['accepted','queued'].includes(local?.status) && ['ready','retry','accepted'].includes(server?.status)) {
    const address=x=>String(x??'').trim().toLowerCase();
    const changed=['recipient','cc'].some(k=>address(local[k]) && address(server[k]) &&
      address(local[k])!==address(server[k]));
    if(changed || (local.loadNumber && server.loadNumber && server.loadNumber!==local.loadNumber))
      return changedReceipt();
  }
  const current=preferPickupReceipt(prior,preferPickupReceipt(queued,server));
  return current?.status==='queued' && server?.awaitBrokerOk===true
    ? {...current,awaitBrokerOk:true} : current;
}

// Adjust only the selection. Every original remains attached to the load.
// A receipt for photos alone cannot satisfy the pickup's BOL requirement.
export function pickupReceiptSelection(docs,mail) {
  if (mail?.status!=='accepted') return null;
  const excluded=new Set(pickupReceiptCoverage(docs,mail).uncovered.map(doc=>doc.id));
  return docs.some(doc=>doc.kind==='bol' && !excluded.has(doc.id)) ? excluded : null;
}

export async function recordManualPickup(files,id,record) {
  if (!id || files.length!==1 || files[0].id!==id || files[0].kind!=='bol') {
    throw Error('Select only the BOL you emailed. Other files will stay on this load.');
  }
  const result=await record('sent:'+id);
  if (!result.terminalProgress?.manuallySentAt) throw Error('Refresh to check the send record.');
  return {status:'accepted',source:'manual',sentAt:result.terminalProgress.manuallySentAt,
    documentIds:[result.terminalProgress.manuallySentDocumentId || id]};
}

const activePickupSends=new WeakMap();
const changedReceipt=()=>({status:'review',reason:'Check the previous email and selected pickup files with dispatch.'});

// Only a confirmed, unsent driver pickup may offer email on the scanner's
// final Upload. A partial packet must resume from the original review.
export function pickupUploadRecipient({mail,load,stop,handled,done,office,demo}) {
  if (office || demo || done || !handled || stop.kind!=='pickup' || stop.pickupReopened ||
    !['ready','retry'].includes(mail.status) || mail.sentParts>0 || !mail.cc ||
    !mail.recipient || mail.loadNumber!==load.load_number) return '';
  return mail.recipient;
}

// Never broaden a scan into the entire saved gallery. Every file in this
// batch must have been acknowledged for this load before sending any part.
export async function submitUploadedBols(client,context,batch,progress) {
  const {load,stop,mail}=context;
  if (!pickupUploadRecipient(context) || client.demoPickup || !batch.length ||
      batch.some(d=>!d?.id || d.load_id!==load.id || d.kind!=='bol' || d.attachment_kind!=='bol' || d.is_ready===false)) {
    return {status:'unavailable',reason:'Review the BOL files and broker before sending.'};
  }
  const {files}=selectedPacket(batch,new Set());
  const result=await submitPickup(client,load.id,stop.key,mail,files,progress);
  if (result.status==='accepted' && (result.recipient!==mail.recipient || result.cc!==mail.cc ||
      !sameSelection(result.documentIds,files.map(originalId)))) return {status:'review'};
  return result;
}

// The durable queue already reads the current status immediately before
// submitting. The interactive wizard may still hold an older review.
export async function submitPickup(client,loadId,stopKey,review,files,progress,{refresh=false}={}) {
  const key=JSON.stringify([loadId,stopKey]);
  const active=activePickupSends.get(client) || new Set();
  if (active.has(key)) return {status:'sending'};
  activePickupSends.set(client,active);
  active.add(key);
  try {
    if (refresh) {
      if (!['ready','retry'].includes(review?.status)) return changedReceipt();
      const current=await pickupMailStatus(client,loadId,stopKey);
      if (!['accepted','ready','retry'].includes(current.status)) return current;
      if (!samePickupRoute(review,current)) return changedReceipt();
      if (current.status==='accepted') {
        if (review.sentParts>0 && (current.parts!==review.parts || !sameSelection(current.documentIds,review.documentIds||[])))
          return changedReceipt();
        return pickupReceiptCoverage(files,current).complete ? current : changedReceipt();
      }
      if ((current.sentParts||0)!==(review.sentParts||0) ||
          (current.sentParts>0 && (current.parts!==review.parts || !sameSelection(current.documentIds,review.documentIds||[])))) {
        return changedReceipt();
      }
      review=current;
    }
    const result=await sendPickupParts(client,loadId,stopKey,review,files,progress);
    if (result.status==='accepted') {
      // Older single-email scanner clients return a bare acknowledgement.
      // The queue and wizard still require independent receipt coverage.
      const legacy=!refresh && !review.sentParts && result.source==null &&
        result.parts==null && result.sentParts==null && pickupParts(files).length===1 &&
        (result.documentIds==null || sameSelection(result.documentIds,files.map(originalId)));
      if (!samePickupRoute(review,result) || (!legacy && !pickupReceiptCoverage(files,result).complete)) return changedReceipt();
    }
    return result;
  } finally {
    active.delete(key);
  }
}

async function sendPickupParts(client,loadId,stopKey,review,files,progress=()=>{}) {
  const documentIds=files.map(originalId);
  if (!documentIds.every(validId) || [...indexPickupIds(files).values()].includes(null)) return changedReceipt();
  const newParts=pickupParts(files).length,legacyParts=pickupParts(files,2_900_000).length;
  const validParts=new Set([newParts,legacyParts]);
  const sent=review?.sentParts||0;
  // The isolated demo transport exercises interrupted multipart recovery.
  // Real submissions are additionally bounded in rr_claim_pickup_mail.
  if(!client.demoPickup&&!sent&&pickupBatchIssue(files))return {status:'attachment_limit',reason:pickupBatchIssue(files)};
  // Frozen multipart receipts retain their original server boundaries.
  let parts=sent>0?review.parts:newParts;
  if (!['ready','retry'].includes(review?.status) || !review.recipient || !review.cc || !files.some(d=>d.kind==='bol') ||
      (sent>0 && (!sameSelection(review.documentIds,documentIds) || !validParts.has(parts) || sent>=parts))) {
    return {status:'unavailable',reason:'Check the original pickup documents with dispatch.'};
  }
  const body={loadId,stopKey,loadNumber:review.loadNumber,awaitBrokerOk:review.awaitBrokerOk,
    recipient:review.recipient,cc:review.cc,documentIds};
  // One tap, one immutable selection. A fresh server claim advances exactly
  // one part. Never blindly retry a request after a timeout or a lost receipt.
  for (let part=sent+1;part<=parts;part++) {
    progress(part,parts);
    try {
      const {data,error}=await client.functions.invoke('rr-pickup-packet',{body,timeout:65000});
      if (error || !data?.status) break;
      if (['continue','accepted','retry'].includes(data.status) &&
          (data.recipient!==review.recipient || data.cc!==review.cc)) break;
      if (data.status==='continue') {
        if(part===1&&sent===0&&validParts.has(data.parts)&&sameSelection(data.documentIds,documentIds))parts=data.parts;
        if (part>=parts || data.sentParts!==part || data.parts!==parts || !sameSelection(data.documentIds,documentIds)) break;
        continue;
      }
      if(data.status==='accepted'&&part===1&&sent===0&&validParts.has(data.parts)&&sameSelection(data.documentIds,documentIds))parts=data.parts;
      if (data.status==='accepted' && parts>1 && (data.sentParts!==parts || data.parts!==parts ||
          !sameSelection(data.documentIds,documentIds))) break;
      if (data.status==='retry' && part>1 && data.sentParts!==part-1) break;
      return data;
    } catch {break;}
  }
  const current=await pickupMailStatus(client,loadId,stopKey);
  if (current.status==='accepted' && parts>1 && (current.sentParts!==parts || current.parts!==parts ||
      !sameSelection(current.documentIds,documentIds))) return changedReceipt();
  return current.status==='ready' ? {status:'unknown'} : current;
}
