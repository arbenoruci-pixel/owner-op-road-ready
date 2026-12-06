import {pickupMailMaxBytes,pickupMailMaxFiles} from '../../supabase/functions/rr-pickup-packet/message.js';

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

export function selectedPacket(docs,excluded) {
  const selected=docs.filter(d=>!excluded.has(d.id));
  const seen=new Set();
  // Prefer a BOL over an identical photo filed under a second category.
  const files=[...selected.filter(d=>d.kind==='bol'),...selected.filter(d=>d.kind!=='bol')].filter(d=>{
    const key=d.sha256 || d.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const bytes=files.reduce((n,d)=>n+Number(d.byte_size||0),0);
  const hasBol=files.some(d=>d.kind==='bol');
  const issue=!hasBol ? 'Select a BOL to email the broker.' :
    files.length>pickupMailMaxFiles || bytes>pickupMailMaxBytes ?
      'Select fewer files or rescan large pages. Email holds up to '+pickupMailMaxFiles+' files and '+(pickupMailMaxBytes/1000000)+' MB total.' : '';
  return {files,hasBol,bytes,issue,duplicates:selected.length-files.length};
}

export function pickupDraft(key) {
  try {
    const draft=JSON.parse(sessionStorage.getItem(key));
    if (draft && [2,3,4].includes(draft.step) && Array.isArray(draft.exclude)) return draft;
  } catch {}
  return {step:2,exclude:[]};
}

export function rememberPickup(key,step,exclude) {
  try {
    if (!step) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,JSON.stringify({step,exclude:[...exclude]}));
  } catch {}
}

export async function pickupMailStatus(client,loadId,stopKey) {
  try {
    const {data,error}=await client.rpc('rr_pickup_mail_status',{p_load_id:loadId,p_stop_key:stopKey});
    if (!error && data?.status) return data;
  } catch {}
  return {status:'unknown'};
}

export async function submitPickup(client,loadId,stopKey,review,files) {
  if (!['ready','retry'].includes(review?.status) || !review.recipient || !review.cc || !files.some(d=>d.kind==='bol')) {
    return {status:'unavailable'};
  }
  try {
    const {data,error}=await client.functions.invoke('rr-pickup-packet',{
      body:{loadId,stopKey,loadNumber:review.loadNumber,awaitBrokerOk:review.awaitBrokerOk,recipient:review.recipient,cc:review.cc,documentIds:files.map(d=>d.id)},
      timeout:65000,
    });
    if (!error && data?.status && (data.status!=='accepted' ||
      (data.recipient===review.recipient && data.cc===review.cc))) return data;
  } catch {}
  // The provider may already have accepted the email. Only read the receipt here.
  const current=await pickupMailStatus(client,loadId,stopKey);
  return current.status==='ready' ? {status:'unknown'} : current;
}
