import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';
const lib='lib/owner-op-cloud/';
copyFileSync(new URL('./archive-history.js',import.meta.url),lib+'recoveryArchiveHistory.js');
function patch(name,edits) {
  const file=lib+name,old=readFileSync(file,'utf8');
  if(old.includes("from './recoveryArchiveHistory.js'"))return;
  let source=old;
  for(const [before,after] of edits) {
    assert.equal(source.split(before).length,2,'Archive recovery anchor changed: '+before);
    source=source.replace(before,()=>after);
  }
  writeFileSync(file,source);
}
patch('confirmedDutyDelivery.js',[
  ["import {cloudClient}", "import {archiveEvidenceReady,protectAppliedAudit} from './recoveryArchiveHistory.js';\nimport {cloudClient}"],
  ['  if(!receipt) {','  if(!receipt) {\n    const transfer=(await db.sync_meta.get(HANDOFF_KEY))?.value;\n    if(transfer?.archive===true) {\n      const base=(await db.sync_meta.get(\'account-sync-v110455:base\'))?.value;\n      if(!await archiveEvidenceReady(base,lease,transfer,stored.state,job.manifest))return held(\'archive_pending\');\n    }'],
  ['      await queueDayChanges(db,lease.uid,stored.state,plan.state,receipt.committedAt);','      await protectAppliedAudit(db,HANDOFF_KEY,job.manifest,job.id);\n      await queueDayChanges(db,lease.uid,stored.state,plan.state,receipt.committedAt);'],
]);
patch('accountSyncV110455.js',[
  ["import Dexie from 'dexie';","import Dexie from 'dexie';\nimport {retainConfirmedAudits} from './recoveryArchiveHistory.js';"],
  ["conflicts:merge.conflicts.filter(c=>workingRecord(c.key))};","conflicts:merge.conflicts.filter(c=>workingRecord(c.key))};\n    merge=retainConfirmedAudits(merge,local.encoded,handoff);"],
]);
