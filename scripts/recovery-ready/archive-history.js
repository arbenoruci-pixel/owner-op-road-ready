// Only the original phone's explicit corrections may be carried across the
// remaining archive receive. The normal handoff owns all other archive data.
import {same} from './accountCoreV110455.js';
import {encode,piecesOf} from './accountFilesV110455.js';

const historyKey=JSON.stringify(['state','logbookEditHistoryByDay']);
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value) && !value.__rrAccountFile;
const validAudit=entry=>entry?.source==='authorized_manual_correction' && typeof entry.manualCorrectionRequest==='string';
const list=(history,day)=>history[day]===undefined?[]:history[day];
const refs=handoff=>handoff.confirmedAuditEntries??[];
const mismatch=()=>Error('The original correction history differs. The saved versions were kept. Review archive synchronization.');
const readOnlyStorage={upload(){throw mismatch();}};

function subsequence(shorter,longer) {
  let matched=0;
  for(const entry of longer) {
    if(matched===shorter.length)break;
    if(same(entry,shorter[matched]))matched++;
  }
  return matched===shorter.length;
}

async function priorEvidencePresent(incoming,original,uid) {
  if(subsequence(incoming,original))return true;
  let matched=0;
  for(const entry of original) {
    if(matched===incoming.length)break;
    const expected=incoming[matched];
    if(same(entry,expected)){matched++;continue;}
    const known=piecesOf(expected);
    if(!known.size)continue;
    try {
      // The encoder checks each local byte against the archived content hash.
      // Unmatched extra phone entries may contain pieces absent from this row.
      const encoded=await encode(entry,{uid,known,storage:readOnlyStorage});
      if(same(encoded,expected))matched++;
    }catch{}
  }
  return matched===incoming.length;
}

export async function archiveEvidenceReady(base,lease,handoff,book,manifest) {
  if(handoff?.archive!==true)return true;
  if(base?.uid!==lease.uid || !Number.isSafeInteger(base.revision) || base.revision<1 ||
      !object(base.remoteRecords) || !Object.keys(base.remoteRecords).length)return false;
  const remote=base.remoteRecords[historyKey]??{},local=book.logbookEditHistoryByDay??{};
  if(!object(remote) || !object(local) || !Array.isArray(refs(handoff)))return false;
  // Both manifest formats list all days that participate in their evidence.
  if(!object(manifest.signatures))return false;
  try {
    for(const day of Object.keys(manifest.signatures)) {
      const incoming=list(remote,day),original=list(local,day);
      if(!Array.isArray(incoming) || !Array.isArray(original))return false;
      if(!await priorEvidencePresent(incoming,original,lease.uid))return false;
    }
    return true;
  }catch{return false;}
}

export async function protectAppliedAudit(db,handoffKey,manifest,id) {
  const row=await db.sync_meta.get(handoffKey);
  if(!row?.value?.archive)return;
  const handoff=row.value,entries=refs(handoff),previousDays=handoff.confirmedHistoryDays??[];
  if(!Array.isArray(entries) || !Array.isArray(previousDays) || entries.some(ref=>ref.id===id))throw mismatch();
  const nextEntries=manifest.version===2?[...entries,{id,day:manifest.day}]:entries;
  const days=[...new Set([...previousDays,...Object.keys(manifest.signatures)])];
  await db.sync_meta.put({...row,value:{...handoff,confirmedHistoryDays:days,confirmedAuditEntries:nextEntries}});
}

export function retainConfirmedAudits(merge,localRecords,handoff) {
  const days=handoff.confirmedHistoryDays??[],entries=refs(handoff);
  if(!Array.isArray(days) || !Array.isArray(entries))throw mismatch();
  if(!days.length && !entries.length)return merge;
  const local=localRecords[historyKey]??{},remote=merge.records[historyKey]??{};
  if(!object(local) || !object(remote))throw mismatch();
  const history={...remote},conflicts=[...merge.conflicts];
  for(const ref of entries) {
    const source=list(local,ref.day);
    if(!days.includes(ref.day) || !Array.isArray(source) || source.filter(entry=>
      validAudit(entry) && entry.manualCorrectionRequest===ref.id).length!==1)throw mismatch();
  }
  for(const day of days) {
    if(!/^\d{4}-\d\d-\d\d$/.test(day))throw mismatch();
    const phone=list(local,day),cloud=list(remote,day);
    if(!Array.isArray(phone) || !Array.isArray(cloud))throw mismatch();
    if(subsequence(phone,cloud))continue;
    history[day]=phone;
    if(!subsequence(cloud,phone)) {
      conflicts.push({key:JSON.stringify(['logbook-edit-history',day]),recordKey:historyKey,
        memberId:day,local:phone,remote:cloud});
    }
  }
  const records={...merge.records};
  if(Object.keys(history).length || Object.hasOwn(records,historyKey))records[historyKey]=history;
  return {records,conflicts};
}
