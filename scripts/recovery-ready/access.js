'use client';
import {cloudClient,cloudSession} from './client.js';
import {bounded} from './mirrorCoreV110450.js';
import {sessionId,deviceSessionStatus,HANDOFF_KEY} from './deviceSessionV110463.js';
const DEVICE='owner-op-cloud-mirror-v1:device',OWNER='owner-op-account-data-owner-v1';
const ownerPrefix='owner-op-record-sync-v1:';
let observed=null,epoch=0,watcher=null,recordOwner=null;
export function resetRecoveryOwnerRead(){recordOwner=null;}
const host=()=>typeof window!=='undefined' && location.pathname==='/logbook-recovery' && location.hash==='#confirmed-duty';
export const onConfirmedRecovery=host;
export const held=reason=>({deferred:true,reason});
function invalidate(){observed=null;recordOwner=null;epoch++;}
if(typeof window!=='undefined'){
  window.addEventListener('offline',invalidate);window.addEventListener('pagehide',invalidate);
  window.addEventListener('storage',e=>{if(!e.key || e.key===DEVICE || e.key===OWNER)invalidate();});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')invalidate();});
}
const activeIdentity=(session,lease)=>!!session?.user?.id && !!lease && session.user.id===lease.uid && sessionId(session)===lease.sid;
export function recoveryStatus(){
  if(!host()) return deviceSessionStatus();
  if(observed && (observed.deviceId!==localStorage.getItem(DEVICE) || !navigator.onLine || document.visibilityState==='hidden')) invalidate();
  return observed;
}
export async function observeRecoveryDevice(){
  if(!host()) return held('route');
  if(!navigator.onLine)return held('offline');
  if(document.visibilityState!=='visible')return held('hidden');
  const installation=localStorage.getItem(DEVICE);
  if(!installation)return held('wrong_device');
  const client=cloudClient();
  if(!watcher)watcher=client.auth.onAuthStateChange((event,session)=>{
    if(event==='SIGNED_OUT' || (observed && !activeIdentity(session,observed)))invalidate();
  });
  const version=epoch,session=await bounded(cloudSession(),12000),sid=sessionId(session);
  if(!session?.user?.id || !sid){invalidate();return held('wrong_device');}
  const {data,error}=await bounded(client.rpc('rr_recovery_device_v1',{p_device:installation}),15000);
  if(error){invalidate();if(error.code==='42501')return held('wrong_device');throw error;}
  const latest=await bounded(cloudSession(),10000);
  if(epoch!==version || !host() || document.visibilityState!=='visible' || !navigator.onLine || localStorage.getItem(DEVICE)!==installation)
    return held('waiting_device');
  if(!data?.active || data.uid!==session.user.id || data.sid!==sid || data.deviceId!==installation || !activeIdentity(latest,data)){
    invalidate();return held('wrong_device');
  }
  if(data.receive===true){invalidate();return held('handoff');}
  if(data.receive!==false || !Number.isSafeInteger(data.generation) || data.generation<1){invalidate();return held('waiting_device');}
  observed={...data,checkedAt:Date.now()};
  return {lease:observed};
}

export function recoveryActivity(state,phase,standalone=host()){
  if(!navigator.onLine)return 'offline';
  if(document.visibilityState!=='visible')return 'hidden';
  if(phase==='account_mismatch' || phase==='conflict')return 'account_conflict';
  if(phase==='syncing')return 'sync';
  if(!state)return 'snapshot';
  if((state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary')!=='driver_primary')return 'driver';
  if(state.currentStatus==='D' || state.manualDrivingSession?.active===true || state.gpsTrip?.status==='active')return 'driving';
  if(!standalone && (['driveMode','dot'].includes(state.view) || state.sheet || state.selectMode))return 'editor';
  if(document.querySelector('dialog[open],[aria-modal="true"]') || document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))return 'editor';
  return null;
}

export async function recoveryOwnerReason(db,lease){
  const bound=localStorage.getItem(OWNER);
  if(!lease?.uid || (bound && bound!==lease.uid))return 'owner';
  // The normal writer stores the UID verbatim. Some older copies only have
  // the persisted account base and owner-scoped record sync stamps.
  const scope=[lease.uid,lease.sid,lease.generation].join(':');
  if(!recordOwner || recordOwner.scope!==scope || recordOwner.db!==db){
    const base=(await db.sync_meta.get('account-sync-v110455:base'))?.value;
    recordOwner={db,scope,uid:base?.uid,hasRecords:Number.isSafeInteger(base?.revision) && base.revision>0 &&
      !!base.records && typeof base.records==='object' && Object.keys(base.records).length>0};
  }
  if(recordOwner.uid && recordOwner.uid!==lease.uid)return 'owner';
  const keys=await db.sync_meta.where('key').startsWith(ownerPrefix).primaryKeys();
  const ids=keys.map(k=>String(k).match(/^owner-op-record-sync-v1:([a-f0-9-]{36}):/i)?.[1]).filter(Boolean);
  if(ids.some(id=>id!==lease.uid))return 'owner';
  if(!bound && (recordOwner.uid!==lease.uid || !recordOwner.hasRecords || !ids.includes(lease.uid)))return 'owner';
  const row=await db.sync_meta.get(HANDOFF_KEY);
  if(!row)return null;
  const handoff=row.value;
  if(handoff?.uid && handoff.uid!==lease.uid)return 'owner';
  if(!handoff || handoff.uid!==lease.uid || !Number.isSafeInteger(handoff.generation) ||
      handoff.generation<1 || handoff.generation>lease.generation ||
      typeof handoff.records!=='boolean' || typeof handoff.archive!=='boolean')return 'journal';
  if(handoff.records)return 'records_pending';
  return null;
}
