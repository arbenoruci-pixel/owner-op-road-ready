'use client';
import {cloudClient} from './client.js';
import {assertActiveDevice,deviceId,deviceSessionStatus,HANDOFF_KEY} from './deviceSessionV110463.js';
import {accountStatus} from './accountSyncV110455.js';
import {getOwnerOpDb} from '../local-db/dexie.js';
import {APP_STATE_KEY,flushAppSnapshots} from '../local-db/appState.js';
import {canonical} from './accountCoreV110455.js';
import {bounded} from './mirrorCoreV110450.js';
import {queueDayChanges} from './logbookHandoffDays.js';
import {prepareConfirmedDelivery} from './confirmedDutyDeliveryCore.js';

const OWNER='owner-op-account-data-owner-v1';
const PREFIX='confirmed-duty-delivery:';
const wake='road-ready-confirmed-duty-delivery';
let lastDiscovery=null;

const ready=lease=>lease?.active===true && lease.receive!==true && Boolean(lease.uid && lease.sid) && Number.isSafeInteger(lease.generation);
const same=(a,b)=>ready(a) && ready(b) && a.uid===b.uid && a.sid===b.sid && a.generation===b.generation;
const scoped=lease=>PREFIX+lease.uid+':'+deviceId()+':'+lease.generation;
function idle() {
  const current=window.__rrAccountState?.();
  return navigator.onLine && document.visibilityState==='visible' && !['syncing','conflict','account_mismatch'].includes(accountStatus().phase) &&
    current && (current.activeDriverId || current.teamDrivers?.[0]?.id || 'driver_primary')==='driver_primary' &&
    current.currentStatus!=='D' && !['driveMode','dot'].includes(current.view) && !current.sheet && !current.selectMode &&
    !document.querySelector('dialog[open],[aria-modal="true"]') &&
    !document.activeElement?.matches('input,textarea,select,[contenteditable=true]');
}
async function rpc(name,args) {
  const {data,error}=await bounded(cloudClient().rpc(name,args));
  if(error) throw error;
  return data;
}
async function eligible(lease,db) {
  if(!same(lease,deviceSessionStatus()) || localStorage.getItem(OWNER)!==lease.uid || !idle()) return false;
  const transfer=(await db.sync_meta.get(HANDOFF_KEY))?.value;
  return !transfer || (transfer.uid===lease.uid && transfer.records!==true && transfer.archive!==true);
}
function appliedRowsMatch(state,manifest) {
  return manifest.candidates.every(c=>{
    const matches=state.eventsByDay?.[c.day]?.filter(row=>row.id==='confirmed_duty_'+c.id) || [];
    const [row]=matches;
    return matches.length===1 && row.source==='driver_confirmed_duty_continuation' && row.driverId===manifest.driverId &&
      row.status===c.status && row.startMin===c.startMin && row.endMin===c.endMin &&
      row.previousEventId===c.anchorId && row.previousEventDay===c.anchorDay &&
      row.nextEventId===c.nextId && row.nextEventDay===c.nextDay;
  });
}
async function lockedDelivery(lease,db) {
  if(!await eligible(lease,db)) return {deferred:true};
  const params={p_device:deviceId(),p_generation:lease.generation};
  const job=await rpc('rr_pending_duty_repair_v1',params);
  if(!job) return {};
  if(typeof job.id!=='string' || !job.manifest) throw Error('The saved duty request was incomplete.');
  const key=scoped(lease)+':'+job.id;
  const journal=(await db.sync_meta.get(key))?.value;
  const ack=async(status,receipt)=>{
    if(!same(lease,await assertActiveDevice()) || !await eligible(lease,db)) return {deferred:true};
    const recorded=await rpc('rr_ack_duty_repair_v1',{...params,p_job:job.id,p_status:status,p_receipt:receipt});
    if(recorded?.id!==job.id || recorded.status!==status) throw Error('Could not verify the request receipt. Reconnect to retry.');
    return {status,...(status==='conflict'?{error:receipt.reason}:{})};
  };
  await flushAppSnapshots();
  const stored=await db.app_snapshots.get(APP_STATE_KEY);
  if(!stored?.state || canonical(stored.state)!==canonical(window.__rrAccountState())) return {deferred:true};
  if(journal && (journal.manifest!==canonical(job.manifest) || !appliedRowsMatch(stored.state,job.manifest))) {
    return ack('conflict',{reason:'The saved correction receipt differs from the current phone copy.'});
  }
  let receipt=journal?.receipt;
  if(!receipt) {
    const now=new Date();
    const plan=prepareConfirmedDelivery(stored.state,job.manifest,now);
    if(!plan.ok) return ack('conflict',{reason:plan.reason});
    const localBefore=canonical(stored.state);
    receipt={phase:'applied',jobId:job.id,days:plan.days,candidateIds:plan.candidateIds,committedAt:now.toISOString()};
    // A withdrawn or replaced request must never apply after a slow preview.
    const latest=await rpc('rr_pending_duty_repair_v1',params);
    if(!latest || latest.id!==job.id || canonical(latest.manifest)!==canonical(job.manifest)) return {deferred:true};
    const leaseAgain=await assertActiveDevice();
    if(!same(lease,leaseAgain) || !await eligible(lease,db)) return {deferred:true};
    await db.transaction('rw',db.app_snapshots,db.sync_meta,async()=>{
      const fresh=await db.app_snapshots.get(APP_STATE_KEY);
      if(canonical(fresh)!==canonical(stored) || localBefore!==canonical(window.__rrAccountState()) ||
          !same(lease,deviceSessionStatus()) || !idle()) throw Error('The phone changed. Reopen the logbook to retry.');
      // Save the untouched original and the exact authorized delta together
      // with the normal outgoing day queue. A restart never applies it twice.
      await db.app_snapshots.add({key:key+':before',state:stored.state,updated_at:receipt.committedAt});
      await queueDayChanges(db,lease.uid,stored.state,plan.state,receipt.committedAt);
      await db.app_snapshots.put({...stored,key:APP_STATE_KEY,state:plan.state,updated_at:receipt.committedAt});
      await db.sync_meta.put({key:'last_local_write_at',value:receipt.committedAt,updated_at:receipt.committedAt});
      await db.sync_meta.put({key,value:{receipt,manifest:canonical(job.manifest)},updated_at:receipt.committedAt});
      await db.sync_meta.put({key:scoped(lease)+':latest',value:receipt,updated_at:receipt.committedAt});
      if(localBefore!==canonical(window.__rrAccountState()) || !same(lease,deviceSessionStatus()) || !idle())
        throw Error('The phone changed during the correction. No interval was replaced.');
    });
    window.dispatchEvent(new CustomEvent('road-ready-account-apply',{detail:plan.state}));
    window.dispatchEvent(new CustomEvent('road-ready-local-saved',{detail:{scope:'records',source:'confirmed-duty-delivery'}}));
  }
  const persisted=(await db.app_snapshots.get(APP_STATE_KEY))?.state;
  if(!persisted || !appliedRowsMatch(persisted,job.manifest)) throw Error('The saved phone copy could not be verified.');
  window.dispatchEvent(new CustomEvent(wake));
  return ack('applied',{candidateIds:receipt.candidateIds,days:receipt.days,committedAt:receipt.committedAt});
}

export async function getConfirmedDeliveryReceipt() {
  const lease=deviceSessionStatus();
  if(!ready(lease) || localStorage.getItem(OWNER)!==lease.uid) return null;
  const value=(await getOwnerOpDb()?.sync_meta.get(scoped(lease)+':latest'))?.value;
  return same(lease,deviceSessionStatus()) && localStorage.getItem(OWNER)===lease.uid ? value || null : null;
}

export async function checkConfirmedDutyDelivery({applyHere=false}={}) {
  if(!navigator.locks?.request || !idle()) return {deferred:true};
  const db=getOwnerOpDb(),lease=deviceSessionStatus();
  if(!db || !ready(lease) || !await eligible(lease,db)) return {deferred:true};
  if(applyHere) {
    if(location.pathname!=='/logbook-recovery' || location.hash!=='#confirmed-duty') return {deferred:true};
    return navigator.locks.request('road-ready-account-sync-v110455',{ifAvailable:true},account=>account?
      navigator.locks.request('road-ready-record-editor-v1',{ifAvailable:true},editor=>editor?
        navigator.locks.request('road-ready-recovery-storage',()=>lockedDelivery(lease,db)):{deferred:true}):{deferred:true});
  }
  const scope=scoped(lease);
  if(lastDiscovery?.scope===scope && Date.now()-lastDiscovery.at<5*60*1000) return {};
  lastDiscovery={scope,at:Date.now()};
  let job;
  try {job=await rpc('rr_pending_duty_repair_v1',{p_device:deviceId(),p_generation:lease.generation});}
  catch(error){lastDiscovery=null;throw error;}
  if(!job) return {};
  await flushAppSnapshots();
  const saved=(await db.app_snapshots.get(APP_STATE_KEY))?.state;
  if(!saved || !await eligible(lease,db) || canonical(saved)!==canonical(window.__rrAccountState()) ||
      window.__OWNER_OP_BUSINESS_STORE_VOLATILE_V10963__) {lastDiscovery=null;return {deferred:true};}
  window.location.assign('/logbook-recovery#confirmed-duty');
  return {opening:true};
}
