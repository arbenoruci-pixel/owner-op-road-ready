import {importDate, mileagePeriod, quarterPeriod} from './core.js';
import {auditAccountId, saveTruckAuditEvidence, TRUCK_AUDIT_EVENT} from './truckAuditData.js';

const targets = ['driver', 'vehicle'];
const rounded = n => Math.round(n * 1e6) / 1e6;
const sourceMiles = (day, target) => target === 'driver' ? day.recordedMiles : day.gatewayMiles;
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
const key = (...parts) => parts.map(encodeURIComponent).join(':');
const scopePrefix = s => key('rr-truck-audit-v1', s.accountId, 'link', 'officer-mileage', s.truck, s.driverId, s.quarter) + ':';
const rule = target => 'officer-mileage-' + target;

export function correctionScope(accountId, report) {
  return {accountId, truck:report.truck, driverId:report.driverId, quarter:report.key};
}
function assertScope(scope, deps) {
  if (!scope.accountId || (deps.account || auditAccountId)() !== scope.accountId || !scope.truck || !scope.driverId || !/^\d{4}-Q[1-4]$/.test(scope.quarter)) {
    throw Error('Reopen the review with the same account, truck, driver and quarter.');
  }
}
async function dbFor(deps) {
  const db=deps.db || (await import('../../../../lib/local-db/dexie.js')).getOwnerOpDb();
  if (!db) throw Error('The audit archive is unavailable on this device.');
  return db;
}
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])) : value;
const stamp = async value => digest(new TextEncoder().encode(JSON.stringify(stable(value))));

export async function mileageSourceDays(report, teamDays = []) {
  const teams=new Map(teamDays.map(row=>[row.date,row]));
  const driverDays=new Map(report.days.map(row=>[row.date,row]));
  const comparable=new Map(report.dailyComparison.map(row=>[row.date,row]));
  const dates=[...new Set([...driverDays.keys(),...comparable.keys(),...teams.keys()])].sort();
  const result=await Promise.all(dates.map(async date=>{
    const driver=driverDays.get(date), pair=comparable.get(date), team=teams.get(date) || null;
    const rows=report.gatewayRows.filter(row=>mileagePeriod(row).start===date && !mileagePeriod(row).aggregate);
    const touches=row=>{const p=mileagePeriod(row);return (!p.start || p.start<=date) && (!p.end || p.end>=date);};
    const issues=[...report.invalidRows.filter(touches),...report.conflicts.flatMap(v=>[v.incoming,...v.saved]).filter(touches)];
    const recordedMiles=pair?.recordedMiles ?? driver?.miles ?? null, gatewayMiles=pair?.gatewayMiles ?? null;
    const mismatchedZone=Boolean(driver?.timezone && rows.some(row=>row.timezone && row.timezone!==driver.timezone));
    const day={date,recordedMiles,gatewayMiles,team,mismatchedZone,driverDisputed:Boolean(driver?.conflict || driver?.needsRecertification),vehicleDisputed:issues.length>0};
    const sorted=values=>values.map(item=>JSON.stringify(stable(item))).sort();
    day.fingerprint=await stamp([report.truck,report.driverId,report.key,date,driver,recordedMiles,gatewayMiles,sorted(rows),sorted(issues),team?.sourceKey || team]);
    return [date,day];
  }));
  return Object.fromEntries(result);
}

const current = (records,date,target) => records.filter(r=>r.date===date && r.target===target).sort((a,b)=>b.revision-a.revision)[0];
function status(record, day) {
  if (!record) return 'original';
  if (record.action==='reopen') return 'reopened';
  return record.fingerprint===day?.fingerprint && record.proofAvailable===true ? 'active' : 'stale';
}
export function projectMileageDays(days, records) {
  const out={};
  for (const [date,day] of Object.entries(days)) {
    const driver=current(records,date,'driver'), vehicle=current(records,date,'vehicle');
    const driverStatus=status(driver,day), vehicleStatus=status(vehicle,day);
    const driverMiles=driverStatus==='active' ? driver.revisedMiles : day.recordedMiles;
    const vehicleMiles=vehicleStatus==='active' ? vehicle.revisedMiles : day.gatewayMiles;
    // A personal correction cannot silently change either the other driver's miles
    // or the independently signed team total.
    const comparedDriver=day.team ? (day.team.status==='verified' ? day.team.teamMiles : null) : driverMiles;
    const originalDriver=day.team ? (day.team.status==='verified' ? day.team.teamMiles : null) : day.recordedMiles;
    const blocked=day.driverDisputed || day.vehicleDisputed || day.mismatchedZone || (day.team && day.team.difference==null);
    out[date]={...day,driverMiles,vehicleMiles,driverStatus,vehicleStatus,driverRecord:driver,vehicleRecord:vehicle,
      difference:blocked || comparedDriver==null || vehicleMiles==null ? null : rounded(vehicleMiles-comparedDriver),
      sourceDifference:blocked || originalDriver==null || day.gatewayMiles==null ? null : rounded(day.gatewayMiles-originalDriver)};
  }
  return out;
}

export function quarterMileageAdjustmentTotals(dates) {
  const days=Object.values(dates);
  function totals(target) {
    const active=days.filter(d=>d[target+'Status']==='active');
    const difference=active.reduce((amount,d)=>amount+d[target+'Miles']-sourceMiles(d,target),0);
    return {count:active.length,adjustment:rounded(difference)};
  }
  return {driver:totals('driver'),vehicle:totals('vehicle')};
}

function matchingScope(row,scope) {
  return row && row.kind==='officer-mileage' && ['accountId','truck','driverId','quarter'].every(k=>row[k]===scope[k]);
}
async function readScope(db,scope) {
  return (await db.document_links_local.where('local_id').startsWith(scopePrefix(scope)).toArray())
    .map(row=>row.truckAudit).filter(row=>matchingScope(row,scope)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.revision-a.revision);
}
async function proofAvailable(db, row, scope, blobChecks) {
  const link=(await db.document_links_local.get(row.sourceRef))?.truckAudit;
  if (!link || link.kind!=='evidence' || link.accountId!==scope.accountId || link.truck!==scope.truck || link.driverId!==scope.driverId ||
      link.quarter!==scope.quarter || link.ruleId!==rule(row.target) || link.periodStart!==row.date || link.periodEnd!==row.date || link.sha256!==row.sourceSha256) return false;
  if (!blobChecks.has(link.originalId)) {
    blobChecks.set(link.originalId,(async()=>{
      const stored=(await db.document_blobs.get('blob-'+link.originalId))?.blob;
      return stored?.size===link.bytes && await digest(await stored.arrayBuffer())===link.sha256;
    })());
  }
  return blobChecks.get(link.originalId);
}
export async function readMileageCorrections(scope, deps={}) {
  assertScope(scope,deps);
  const db=await dbFor(deps), records=await readScope(db,scope), blobChecks=new Map();
  const latest=new Map();
  for(const row of records) {
    const key=row.date+'|'+row.target;
    if(!latest.has(key) || latest.get(key).revision<row.revision)latest.set(key,row);
  }
  // Only the latest adjustment affects the audit. Check each distinct original
  // one at a time so multiple large PDFs cannot exhaust a phone's memory.
  const result=[];
  for(const row of records) {
    const head=latest.get(row.date+'|'+row.target);
    const available=head===row && row.action==='adjust' ? await proofAvailable(db,row,scope,blobChecks) : false;
    result.push({...row,proofAvailable:available});
  }
  assertScope(scope,deps);
  return result;
}
const miles = raw => {
  const str=String(raw??'').trim();
  return /^\d+(?:\.\d{1,6})?$/.test(str) && Number.isSafeInteger(Math.round(Number(str)*1e6)) ? Number(str) : null;
};

export async function saveMileageCorrection(input,deps={}) {
  const {scope,date,target,action,expectedId,reason}=input;
  assertScope(scope,deps);
  const period=quarterPeriod(scope.quarter);
  if (!date || importDate(date)!==date || date<period.start || date>period.end || !targets.includes(target) || !['adjust','reopen'].includes(action))
    throw Error('Choose a dated mileage record in this quarter.');
  const note=String(reason || '').trim();
  if (!note || note.length>1800) throw Error('Describe why the review value should change.');
  const db=await dbFor(deps);
  const existing=current(await readScope(db,scope),date,target);
  if((existing?.id || '')!==(expectedId || ''))throw Error('Another review changed this date. Refresh before saving.');
  let proof=null, day=null, revisedMiles=null;
  if (action==='adjust') {
    day=await input.currentDay();
    if (!day || day.date!==date || !day.fingerprint || day.fingerprint!==input.fingerprint) throw Error('The mileage sources changed. Review this date again.');
    if (sourceMiles(day,target)===null || (target==='driver' ? day.driverDisputed : day.vehicleDisputed)) throw Error('Resolve missing or conflicting source records before adjusting this mileage.');
    revisedMiles=miles(input.revisedMiles);
    if (revisedMiles===null) throw Error('Enter the total shown by the source, in miles, with up to six decimal places.');
    if (!expectedId && revisedMiles===sourceMiles(day,target)) throw Error('The source already has this value. No adjustment is needed.');
    if (!input.file && !input.document) throw Error('Choose the original that documents this mileage.');
    if (!String(input.reference||'').trim() || String(input.reference).length>400) throw Error('Enter the page, trip, line or odometer reference in the original.');
    if (input.evidenceConfirmed!==true) throw Error('Confirm the source identifies this date, truck and distance.');
    proof=await saveTruckAuditEvidence({...scope,ruleId:rule(target),periodStart:date,periodEnd:date,file:input.file,document:input.document},deps);
    day=await input.currentDay();
    if (!day || day.fingerprint!==input.fingerprint) throw Error('The mileage sources changed while filing the original. Review the date again.');
  }
  assertScope(scope,deps);
  const saved=await db.transaction('rw',db.document_links_local,async()=>{
    assertScope(scope,deps);
    const previous=current(await readScope(db,scope),date,target);
    if ((previous?.id || '')!==(expectedId || '')) throw Error('Another review changed this date. Refresh before saving.');
    if (action==='reopen' && previous?.action!=='adjust') throw Error('There is no saved adjustment to reopen.');
    if (input.isCurrent && !input.isCurrent()) throw Error('The selected source or account changed. Reopen the comparison.');
    const revision=(previous?.revision || 0)+1, id=scopePrefix(scope)+key(date,target,revision);
    const base=action==='adjust' ? sourceMiles(day,target) : previous.originalMiles;
    const before=previous?.action==='adjust' && (action==='reopen' || previous.fingerprint===day?.fingerprint) ? previous.revisedMiles : base;
    const record={...scope,id,kind:'officer-mileage',revision,previousId:previous?.id || '',date,target,action,
      originalMiles:base,beforeMiles:before,revisedMiles:action==='adjust' ? revisedMiles : null,reason:note,reference:action==='adjust' ? String(input.reference).trim() : '',
      sourceRef:proof?.id || '',sourceSha256:proof?.sha256 || '',sourceName:proof?.name || '',fingerprint:day?.fingerprint || previous.fingerprint,createdAt:new Date().toISOString()};
    await db.document_links_local.add({local_id:id,driver_id:scope.driverId,link_type:'truck_audit_officer_mileage',document_id:proof?.originalId || null,
      truckAudit:record,created_at:record.createdAt,updated_at:record.createdAt});
    assertScope(scope,deps);
    return record;
  });
  if(deps.notify) deps.notify(); else if(typeof window!=='undefined')window.dispatchEvent(new Event(TRUCK_AUDIT_EVENT));
  return saved;
}
