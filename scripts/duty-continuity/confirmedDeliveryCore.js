import {applyHistoryRepair,planHistoryRepair} from '../../source/src/core/compliance/repairHistory.js';

const fields=['id','day','startMin','endMin','status','anchorDay','anchorId','nextDay','nextId'];
export function prepareConfirmedDelivery(state,manifest,now=new Date()) {
  const fail=reason=>({ok:false,reason});
  if (manifest?.version!==1 || manifest.driverId!=='driver_primary' ||
      (state?.activeDriverId || state?.teamDrivers?.[0]?.id || 'driver_primary')!=='driver_primary') {
    return fail('The primary driver on this phone does not match the request.');
  }
  const rows=manifest.candidates,signatures=manifest.signatures;
  if (!Array.isArray(rows) || !rows.length || rows.length>2000 || !signatures ||
      typeof signatures!=='object' || Array.isArray(signatures) ||
      rows.some(row=>!row || fields.some(k=>!Object.hasOwn(row,k)))) return fail('The approved interval list is incomplete.');
  const needed=new Set(rows.flatMap(row=>[row.day,row.anchorDay,row.nextDay]));
  if (Object.keys(signatures).length!==needed.size || [...needed].some(day=>{
    const sig=state.signatureByDay?.[day],expected=signatures[day];
    return !Object.hasOwn(signatures,day) || !sig?.signed || !expected || sig.certifiedFingerprint!==expected;
  })) return fail('The original signature evidence has changed. Review the dates on this phone.');
  const fresh=planHistoryRepair(state,now),known=new Map(fresh.candidates.map(row=>[row.id,row]));
  if (fresh.driverId!==manifest.driverId || rows.some(row=>!known.has(row.id) ||
    fields.some(key=>known.get(row.id)[key]!==row[key]))) return fail('The original duty boundaries have changed. Review the dates again.');
  const candidateIds=rows.map(row=>row.id);
  const applied=applyHistoryRepair(state,fresh,now,candidateIds);
  return applied.ok ? {...applied,candidateIds} : fail(applied.reason);
}
