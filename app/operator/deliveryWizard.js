const validIds=value=>Array.isArray(value) && value.length<=1000 && value.every(id=>typeof id==='string' && /^[0-9a-f-]{36}$/i.test(id));

// Only document IDs and selection choices are retained. Original bytes stay
// on the load; an interrupted email must resume its exact reviewed selection.
export function deliveryDraft(key){
  try{
    const value=JSON.parse(localStorage.getItem(key));
    if(value?.version===1 && validIds(value.excluded) && (value.reviewed===null || validIds(value.reviewed)))return value;
  }catch{}
  return {version:1,excluded:[],reviewed:null};
}

export function rememberDelivery(key,excluded,reviewed,reviewKey='',packetVersion=deliveryPacketVersion){
  try{
    localStorage.setItem(key,JSON.stringify({version:1,excluded:[...excluded],reviewed,packetVersion,...(reviewKey?{reviewKey}:{})}));
    return true;
  }catch{return false;}
}

export function deliveryReviewKey(recipient,files){
  return JSON.stringify([String(recipient||'').trim().toLowerCase(),files.map(file=>file.id).sort()]);
}

export const deliveryPacketVersion=3;
export const deliveryMailMaxFiles=29; // Reserve attachment 30 for a same-stop lumper receipt.
const previousMaxFiles=16;
export const savedDeliveryVersion=value=>value===deliveryPacketVersion?deliveryPacketVersion:value===2?2:1;
export const deliveryMailMaxBytes=18_000_000;
export const deliveryLegacyMailMaxBytes=3*1024*1024;

// New Finish packets are all-or-nothing. Legacy retries retain the exact
// 16-file boundaries used by their existing immutable server claims.
export function deliveryPacket(files,packetVersion=deliveryPacketVersion){
  const legacy=packetVersion===1||packetVersion===2;
  const maxFiles=legacy?previousMaxFiles:deliveryMailMaxFiles;
  const maxBytes=packetVersion===1?deliveryLegacyMailMaxBytes:deliveryMailMaxBytes;
  const groups=[];
  let bytes=0,totalBytes=0;
  const seen=new Set();
  for(const file of files){
    if(!file?.id || seen.has(file.id))return {groups:[],bytes:totalBytes,issue:'The reviewed document selection changed. Review the saved POD files.'};
    seen.add(file.id);
    const size=Number(file.byte_size||0);
    if(!Number.isFinite(size) || size<0 || size>maxBytes)
      return {groups:[],bytes:totalBytes,issue:'A saved original is too large for broker email. Ask dispatch to send that original.'};
    if(!legacy&&(seen.size>maxFiles||totalBytes+size>maxBytes))
      return {groups:[],bytes:totalBytes+size,issue:'One email can hold up to 29 POD files and 18 MB including the receipt. Ask dispatch to review the saved files.'};
    if(!groups.length || groups.at(-1).length>=maxFiles || bytes+size>maxBytes){groups.push([]);bytes=0;}
    groups.at(-1).push(file);bytes+=size;totalBytes+=size;
  }
  return {groups,bytes:totalBytes,issue:''};
}

function packetResult(states,parts){
  const sentParts=states.filter(state=>state==='accepted').length;
  if(sentParts===parts && parts)return {status:'accepted',sentParts,parts};
  if(states.includes('office_hold'))return {status:parts===1?'office_hold':'review',sentParts,parts};
  for(const status of ['review','unknown','stale','unavailable','attachment_limit','preparing','sending'])
    if(states.includes(status))return {status,sentParts,parts};
  return {status:states.includes('retry') || sentParts?'retry':'ready',sentParts,parts};
}

const partStates=new Set(['ready','accepted','review','office_hold','preparing','sending','retry','unavailable','attachment_limit','stale','unknown']);
async function checkPart(request,group,statusOnly){
  try{const status=await request(group,statusOnly);return partStates.has(status)?status:'unknown';}
  catch{return 'unknown';}
}

export async function deliveryPacketStatus(files,request,packetVersion=deliveryPacketVersion){
  const packet=deliveryPacket(files,packetVersion),parts=packet.groups.length;
  if(packet.issue)return {status:'attachment_limit',sentParts:0,parts:0};
  if(!parts)return {status:'missing',sentParts:0,parts:0};
  const states=[];
  for(const group of packet.groups){
    states.push(await checkPart(request,group,true));
  }
  return packetResult(states,parts);
}

export async function submitDeliveryPacket(files,request,onProgress=()=>{},packetVersion=deliveryPacketVersion){
  // A direct send must wait for the entire packet, even when only a later
  // group is offline. The durable queue resolves upload dependencies first.
  if(files.some(file=>file?.pendingSync || file?.localOnly || (file?.localId && !file.serverId)))
    return {status:'review',sentParts:0,parts:0};
  const packet=deliveryPacket(files,packetVersion),parts=packet.groups.length;
  if(packet.issue)return {status:'attachment_limit',sentParts:0,parts:0};
  if(!parts)return {status:'missing',sentParts:0,parts:0};
  const states=[];
  for(let index=0;index<parts;index++){
    const group=packet.groups[index];
    let state=await checkPart(request,group,true);
    if(['ready','retry'].includes(state)){
      onProgress(index+1,parts);
      state=await checkPart(request,group,false);
      // A lost response can follow provider acceptance. Reconcile the exact
      // group once; another send always needs a confirmed unsent state.
      if(state==='unknown'){
        state=await checkPart(request,group,true);
      }
    }
    states.push(state);
    if(state!=='accepted')return packetResult(states,parts);
  }
  return packetResult(states,parts);
}

// A local POD can have a real logical ID and a null server ID until synced.
// Missing IDs in either a document or a receipt are never evidence of sending.
const presentId=id=>typeof id==='string' && id.trim().length>0;
// A durable receipt remains evidence of its original submission only.
// Never reuse it for a reassigned broker or silently start another email.
export function deliveryMailForRecipient(mail,recipient){
  if(!mail)return null;
  if(!presentId(recipient) || !presentId(mail.recipient) ||
     mail.recipient.trim().toLowerCase()!==recipient.trim().toLowerCase())return {status:'review'};
  return mail;
}

// A saved submission can cover only the exact originals it references.
// Other selected pages need their own stop-scoped receipt or manual record.
export function deliveryMailForSelection(mail,recipient,selection){
  const current=deliveryMailForRecipient(mail,recipient);
  if(!current || !['accepted','queued'].includes(current.status))return current;
  const hold={status:'review',reason:'The saved email does not match all selected POD files. Ask dispatch to check the original submission before finishing.'};
  const {documentIds:ids,serverDocumentIds:aliases,status,parts,sentParts}=current;
  if(!Array.isArray(ids)||!ids.length||!ids.every(presentId)||
     (aliases!=null&&(!Array.isArray(aliases)||aliases.length!==ids.length||!aliases.every(presentId))))return hold;
  if(status==='queued'&&!presentId(current.requestId))return hold;
  const currentPacket=current.mailPacketVersion===deliveryPacketVersion;
  const maxFiles=currentPacket?deliveryMailMaxFiles:previousMaxFiles;
  if(status==='accepted'&&(parts!=null||sentParts!=null||ids.length>maxFiles||currentPacket)&&
      (!Number.isSafeInteger(parts)||parts<Math.ceil(ids.length/maxFiles)||sentParts!==parts||
       (currentPacket&&parts!==1)))return hold;
  const slots=new Map(),matched=new Set();
  for(const [i,id] of ids.entries()){
    for(const key of new Set([id,aliases?.[i]].filter(presentId))){
      if(slots.has(key))return hold;
      slots.set(key,i);
    }
  }
  const pending=new Set(selection.pending);
  let bytes=0;
  for(const doc of selection.chosen){
    const local=slots.get(doc.id),server=slots.get(doc.serverId);
    const i=local??server;
    if(i===undefined){
      if(pending.has(doc))return {...hold,checkPrior:true};
      continue;
    }
    if(matched.has(i)||(server!==undefined&&server!==i)||
       (presentId(doc.serverId)&&aliases&&aliases[i]!==doc.serverId))return hold;
    bytes+=Number(doc.byte_size||0);
    matched.add(i);
  }
  if(status==='accepted' && bytes>(parts??1)*deliveryMailMaxBytes)return hold;
  return matched.size===ids.length ? current : hold;
}

export function deliveryFileStatus(doc,accepted,manuallySent){
  const ids=[doc.id,doc.serverId].filter(presentId);
  if(ids.some(id=>accepted.has(id)))return 'accepted';
  return ids.includes(manuallySent)?'manual':'ready';
}

/** The final driver's tap uses the current saved PODs, even if a prior
 * local review refers to an older file ID. Broker submissions still go
 * through the existing exact-document status check and idempotent queue. */
export function oneTapDeliverySelection(documents=[],excluded=new Set(),accepted=new Set(),manuallySent=null){
  const skipped=new Set(excluded||[]),sent=new Set(accepted||[]);
  const chosen=documents.filter(doc=>presentId(doc?.id) && !doc.rejected && doc.is_current!==false && !skipped.has(doc.id) &&
    !(presentId(doc.serverId) && skipped.has(doc.serverId)) &&
    (doc.kind==='pod'||doc.attachment_kind==='pod') && doc.is_ready===true && doc.operator_visible!==false);
  const pending=chosen.filter(doc=>deliveryFileStatus(doc,sent,manuallySent)==='ready');
  const status=!chosen.length?'missing':pending.length?'ready':
    chosen.every(doc=>deliveryFileStatus(doc,sent,manuallySent)==='accepted')?'accepted':'manual';
  return {chosen,pending,status};
}
