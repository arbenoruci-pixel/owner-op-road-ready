// Personal view preferences only. Keep a bounded set of opaque fingerprints
// on this device, without writing message text or business records to storage.
const limit=256;
const validId=id=>typeof id==='string'&&/^[a-f0-9]{16}$/.test(id);

export function reminderStorageKey(ownerId,viewerId){
  return ownerId&&viewerId?'rr:company-reminders:v1:'+JSON.stringify([ownerId,viewerId]):'';
}

export function reminderKey(item,driver,legacy=false){
  const load=driver?.loads?.find(l=>l.id===item.loadId&&l.operator_id===item.operatorId);
  const billing=load?.billing;
  // A countdown changes every minute. Keep the appointment hidden until
  // its time, stop or urgency changes. A new invoice attempt is a new alert.
  // Cosmetic load edits and polling must not wake a dismissed task. The
  // stop, evidence, invoice revision and urgency still identify a new action.
  const version=JSON.stringify([
    item.operatorId,item.loadId,item.kind,item.id,item.stopKey,item.settlementId,item.weekStart,
    item.at,item.zone,item.tone,item.lastConfirmedAt,item.action,item.detail,
    item.kind==='appointment'?null:item.title,
    legacy?load?.updated_at:item.stopKeys,load?.status,load?.final_pod_id,load?.pod_received_at,
    billing?.revision,billing?.invoiced_at,billing?.invoice_number,billing?.firstlineDelivery,
  ]);
  // FNV-1a for local equality checks. The server still determines all statuses.
  let hash=0xcbf29ce484222325n;
  for(let i=0;i<version.length;i++)
    hash=BigInt.asUintN(64,(hash^BigInt(version.charCodeAt(i)))*0x100000001b3n);
  return hash.toString(16).padStart(16,'0');
}

export function readHidden(storage,key){
  if(!key)return [];
  const raw=storage.getItem(key);
  if(!raw)return [];
  let ids;
  try{ids=JSON.parse(raw);}catch{return [];}
  return Array.isArray(ids)?[...new Set(ids.filter(validId))].slice(-limit):[];
}

export function setHidden(storage,key,id,hide){
  if(!key||!validId(id)||typeof hide!=='boolean')throw Error('Missing reminder or account.');
  const ids=readHidden(storage,key).filter(value=>value!==id);
  if(hide)ids.push(id);
  const next=ids.slice(-limit);
  if(next.length)storage.setItem(key,JSON.stringify(next));
  else storage.removeItem(key);
  return next;
}
