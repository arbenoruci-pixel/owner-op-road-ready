import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

copyFileSync(new URL('./access.js',import.meta.url),'lib/owner-op-cloud/recoveryAccess.js');
copyFileSync(new URL('./RecoveryDeviceGate.jsx',import.meta.url),'source/src/modules/cloud/RecoveryDeviceGate.jsx');
function patch(file,marker,edits){
 let source=readFileSync(file,'utf8');
 if(source.includes(marker))return;
 for(const [before,after] of edits){
   assert.equal(source.split(before).length,2,'Recovery readiness anchor changed: '+before);
   source=source.replace(before,()=>after);
 }
 writeFileSync(file,source);
}
patch('source/src/modules/auth/AuthGate.jsx','DeviceGate=DeviceSessionGate',[
 ['AuthGate({ children })','AuthGate({ children,DeviceGate=DeviceSessionGate })'],
 ['<DeviceSessionGate>{children}</DeviceSessionGate>','<DeviceGate>{children}</DeviceGate>'],
]);
const path='lib/owner-op-cloud/confirmedDutyDelivery.js';
const original=readFileSync(path,'utf8');
if(!original.includes("from './recoveryAccess.js'")){
 const idle=original.slice(original.indexOf('function idle()'),original.indexOf('async function rpc('));
 const eligible=original.slice(original.indexOf('async function eligible('),original.indexOf('function appliedRowsMatch'));
 const initial=original.slice(original.indexOf('  if(!navigator.locks?.request'),original.indexOf('  const scope=scoped(lease);'));
 patch(path,"from './recoveryAccess.js'",[
   ["import {cloudClient}","import {held,observeRecoveryDevice,onConfirmedRecovery,recoveryActivity,recoveryOwnerReason,recoveryStatus,resetRecoveryOwnerRead} from './recoveryAccess.js';\nimport {cloudClient}"],
   ["const scoped=lease=>PREFIX+lease.uid+':'+deviceId()+':'+lease.generation;",
    "const installation=lease=>onConfirmedRecovery()?lease?.deviceId:deviceId();\nconst scoped=lease=>PREFIX+lease.uid+':'+installation(lease)+':'+lease.generation;"],
   [idle,`const activity=()=>recoveryActivity(window.__rrAccountState?.(),accountStatus().phase);
const idle=()=>!activity();
`],
   [eligible,`async function eligibilityReason(lease,db){
  const reason=activity();
  if(reason)return reason;
  if(!same(lease,recoveryStatus()))return 'waiting_device';
  if(onConfirmedRecovery())return recoveryOwnerReason(db,lease);
  if(localStorage.getItem(OWNER)!==lease.uid)return 'owner';
  const transfer=(await db.sync_meta.get(HANDOFF_KEY))?.value;
  return !transfer || (transfer.uid===lease.uid && transfer.records!==true && transfer.archive!==true)?null:'handoff';
}
async function eligible(lease,db){return !await eligibilityReason(lease,db);}
async function recheck(lease,db){
  const fresh=await observeRecoveryDevice();
  if(!fresh.lease)return fresh;
  if(!same(lease,fresh.lease))return held('wrong_device');
  const reason=await eligibilityReason(lease,db);
  return reason?held(reason):null;
}
`],
   ["if(!await eligible(lease,db)) return {deferred:true};\n  const params={p_device:deviceId(),p_generation:lease.generation};",
    "resetRecoveryOwnerRead();\n  const reason=await eligibilityReason(lease,db);\n  if(reason)return held(reason);\n  const params={p_device:installation(lease),p_generation:lease.generation};"],
   ["if(!job) return {};\n  if(typeof job.id","if(!job) return {status:'empty'};\n  if(typeof job.id"],
   ["if(!same(lease,await assertActiveDevice()) || !await eligible(lease,db)) return {deferred:true};",
    "const blocked=await recheck(lease,db);if(blocked)return blocked;"],
   ["if(!stored?.state || canonical(stored.state)!==canonical(window.__rrAccountState())) return {deferred:true};",
    "if(!stored?.state || canonical(stored.state)!==canonical(window.__rrAccountState()))return held('snapshot');"],
   ["canonical(latest.manifest)!==canonical(job.manifest)) return {deferred:true};","canonical(latest.manifest)!==canonical(job.manifest)) return held('changed_request');"],
   ["const leaseAgain=await assertActiveDevice();\n    if(!same(lease,leaseAgain) || !await eligible(lease,db)) return {deferred:true};",
    "const blocked=await recheck(lease,db);if(blocked)return blocked;"],
   ["!same(lease,deviceSessionStatus()) || !idle()) throw Error('The phone changed. Reopen the logbook to retry.');",
    "!same(lease,recoveryStatus()) || !idle() || await recoveryOwnerReason(db,lease)) throw Error('The phone changed. Reopen the logbook to retry.');"],
   ["!same(lease,deviceSessionStatus()) || !idle())\n        throw Error('The phone changed during the correction. No interval was replaced.');",
    "!same(lease,recoveryStatus()) || !idle() || await recoveryOwnerReason(db,lease))\n        throw Error('The phone changed during the correction. No interval was replaced.');"],
   [initial,`  if(!navigator.locks?.request)return held('web_locks');
  if(applyHere && (location.pathname!=='/logbook-recovery' || location.hash!=='#confirmed-duty'))return held('route');
  const activityReason=activity();
  if(activityReason)return held(activityReason);
  const db=getOwnerOpDb();
  if(!db)return held('storage');
  if(applyHere)resetRecoveryOwnerRead();
  const verified=applyHere?await observeRecoveryDevice():{lease:deviceSessionStatus()};
  if(!ready(verified.lease))return verified.reason?verified:held(verified.lease?.receive?'handoff':'waiting_device');
  const lease=verified.lease;
  const reason=await eligibilityReason(lease,db);
  if(reason)return held(reason);
  if(applyHere) {
    return navigator.locks.request('road-ready-account-sync-v110455',{ifAvailable:true},account=>account?
      navigator.locks.request('road-ready-record-editor-v1',{ifAvailable:true},editor=>editor?
        navigator.locks.request('road-ready-recovery-storage',{ifAvailable:true},storage=>storage?lockedDelivery(lease,db):held('locked')):held('locked')):held('locked'));
  }
`],
   ["import {assertActiveDevice,deviceId,deviceSessionStatus,HANDOFF_KEY}","import {deviceId,deviceSessionStatus,HANDOFF_KEY}"],
 ]);
}
