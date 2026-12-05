// A read-only comparison of two evidence sources. Only a dated unit identity can
// attribute an old log to a truck. Today's profile is not historical evidence.
import {canonicalMileage, importDate, jurisdiction, mileagePeriod, numeric, quarterPeriod, statementKey, text} from './core.js';

const unitKey = value => text(value).replace(/^#\s*/, '').toUpperCase();
const periodContains = (period, date) => Boolean(date && date >= period.start && date <= period.end);
const list = value => Array.isArray(value) ? value : [];
const milesValue = value => {
  const source = value && typeof value === 'object'
    ? value.miles ?? value.totalMiles ?? value.manualMiles ?? value.distanceMiles ?? value.dailyMiles ?? value.total : value;
  const miles = numeric(source);
  return miles !== null && miles >= 0 ? miles : null;
};
const originalKey = row => text(row.sourceDocumentId || row.documentId);
const gatewaySource = row => row.mileageBasis === 'motive_gateway' || /\b(motive|keeptruckin|samsara|geotab|vehicle gateway)\b/i.test(text(row.provider));

function driverBook(state, driverId) {
  const active = state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  return driverId === active ? state : state.teamLogbooksByDriverId?.[driverId] || {};
}

function dailyEvidence(state, driverId) {
  const book = driverBook(state, driverId);
  const byDay = new Map();
  const entry = date => {
    if (!byDay.has(date)) byDay.set(date, {date, values: [], units: new Set(), hasRecord: false});
    return byDay.get(date);
  };
  function addUnit(day, unit) {
    if (unit != null && text(unit) && !/^(unknown|none|not set|n\/a|truck not set)$/i.test(text(unit))) day.units.add(unitKey(unit));
  }
  function addValue(day, value, source) {
    if (value == null || value === '') return;
    day.values.push({source, miles: milesValue(value)});
  }
  for (const [name, store] of Object.entries({
    manualMilesByDay: book.manualMilesByDay, dailyMilesByDay: book.dailyMilesByDay,
    milesByDay: book.milesByDay, drivingMilesByDay: book.drivingMilesByDay,
    dailyDrivingMilesByDay: book.dailyDrivingMilesByDay,
  })) {
    for (const [key, v] of Object.entries(store || {})) {
      const date = importDate(v?.logDate || v?.date || v?.day || key);
      if (!date) continue;
      const day = entry(date); day.hasRecord = true;
      addValue(day, v, name); addUnit(day, v?.truck || v?.unitNumber || v?.vehicleNumber);
    }
  }
  const dates = new Set([...Object.keys(book.eventsByDay || {}), ...Object.keys(book.formByDay || {}), ...Object.keys(book.signatureByDay || {})]);
  for (const date of dates) {
    if (!importDate(date)) continue;
    const form = book.formByDay?.[date] || {}, sig = book.signatureByDay?.[date] || {}, events = list(book.eventsByDay?.[date]);
    if (!events.length && !Object.keys(form).length && !sig.signed) continue;
    const day = entry(date); day.hasRecord = true;
    addUnit(day, form.truck);
    // An explicit disagreement between signed and present unit stays unassigned.
    addUnit(day, sig.certificationContext?.form?.truck); addUnit(day, sig.certifiedContent?.form?.truck);
    addUnit(day, sig.certificationContext?.profileAtBackup?.unit);
    for (const event of events) addUnit(day, event?.truck || event?.truckNo || event?.unitNumber);
    for (const key of ['distance', 'distanceMiles', 'miles', 'totalMiles']) addValue(day, form[key], 'form.' + key);
    // The signing serializer stored 0 even when miles were never entered.
    // An explicit daily zero above is evidence; that legacy default alone is not.
    const signedMiles = milesValue(sig.certifiedContent?.miles);
    if (sig.signed && signedMiles > 0) addValue(day, signedMiles, 'certifiedContent.miles');
    day.needsRecertification = Boolean(sig.needsRecertification || sig.changedAfterSignAt || /needs recertification/i.test(book.certifyStatus?.[date] || ''));
    day.signedSnapshotMileage = sig.signed === true && !day.needsRecertification && book.certifyStatus?.[date] === 'Certified' && milesValue(book.manualMilesByDay?.[date]) !== null && signedMiles === milesValue(book.manualMilesByDay?.[date]);
    day.timezone = text(sig.certifiedContent?.homeTimezone || sig.certificationContext?.homeTimezone);
  }
  return [...byDay.values()].sort((a,b) => a.date.localeCompare(b.date)).map(day => {
    const numbers = new Set(day.values.map(row => row.miles));
    return {date:day.date, units:[...day.units].sort(), miles:numbers.size === 1 ? day.values[0].miles : null,
      conflict:numbers.size > 1 || numbers.has(null), needsRecertification:Boolean(day.needsRecertification), timezone:day.timezone || '', signedSnapshotMileage:Boolean(day.signedSnapshotMileage) && !numbers.has(null) && numbers.size === 1, values:day.values};
  });
}

export function quarterTruckOptions({state = {}, owner = {}, driverId = ''}) {
  const bookDriver = driverId || state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  return [...new Set([...list(owner.mileageImports).map(row => unitKey(row.truck)), ...dailyEvidence(state, bookDriver).flatMap(day => day.units), unitKey(state.driver?.truck)].filter(Boolean))].sort();
}

const round = num => Math.round(num * 1e9) / 1e9;
export function quarterDistance({owner = {}, state = {}, driverId = '', truck = '', quarter, today = ''}) {
  const period = quarterPeriod(quarter), selected = unitKey(truck), canonical = canonicalMileage(owner);
  const applies = row => {
    if (selected && row.truck && unitKey(row.truck) !== selected) return false;
    const {start, end} = mileagePeriod(row);
    return (!start || start <= period.end) && (!end || end >= period.start);
  };
  const conflicts = canonical.conflicts.filter(issue => [issue.incoming, ...issue.saved].some(applies));
  const invalidRows = canonical.invalidRows.filter(applies);
  const rows = canonical.rows.filter(row => {
    const dates = mileagePeriod(row);
    return (!selected || unitKey(row.truck) === selected) && periodContains(period, dates.start) && periodContains(period, dates.end);
  });
  const groups = new Map();
  for (const row of rows) {
    const state = jurisdiction(row.state), truck = unitKey(row.truck), key = JSON.stringify([truck,state]);
    if (!groups.has(key)) groups.set(key, {state,truck,miles:0});
    groups.get(key).miles += numeric(row.miles);
  }
  const gatewayRows = rows.filter(gatewaySource);
  const dates = dailyEvidence(state,driverId).filter(day => periodContains(period, day.date));
  const days = selected && driverId ? dates.filter(day => day.units.length === 1 && day.units[0] === selected) : [];
  const unassignedDates = selected && driverId ? dates.filter(day => !day.units.length || day.units.length > 1 && day.units.includes(selected)).map(day => day.date) : [];
  const sourceSum = items => items.length ? round(items.reduce((sum, row) => sum + numeric(row.miles), 0)) : null;
  const recorded = days.filter(day => day.miles !== null && !day.conflict);
  const missingDates = days.filter(day => day.miles === null && !day.conflict).map(day => day.date);
  const disputedDates = days.filter(day => day.conflict || day.needsRecertification).map(day => day.date);
  const gatewayMiles = selected ? sourceSum(gatewayRows) : null, recordedMiles = sourceSum(recorded);
  // Aggregate jurisdiction summaries carry no day-level evidence. Only compare
  // dated source intervals for which the driver also has a usable unit-specific entry.
  const datedGateway = new Map();
  for (const row of gatewayRows) {
    const dates=mileagePeriod(row);
    if (!dates.aggregate && dates.start) datedGateway.set(dates.start,(datedGateway.get(dates.start) || 0)+numeric(row.miles));
  }
  const manualByDay = new Map(recorded.map(row=>[row.date,row.miles]));
  const signedMileageDates = new Set(recorded.filter(day=>day.signedSnapshotMileage).map(day=>day.date));
  const dailyComparison = [];
  if (selected && driverId && datedGateway.size) {
    const union=new Set([...datedGateway.keys(),...manualByDay.keys()]);
    for (const date of [...union].sort()) {
      const gateway=datedGateway.has(date) ? round(datedGateway.get(date)) : null;
      const log=manualByDay.get(date) ?? null;
      dailyComparison.push({date,signedSnapshotMileage:signedMileageDates.has(date),gatewayMiles:gateway,recordedMiles:log,difference:gateway !== null && log !== null ? round(gateway-log) : null});
    }
  }
  const matchedDays=dailyComparison.filter(day=>day.difference !== null);
  const signedMatchedDays=matchedDays.filter(day=>day.signedSnapshotMileage);
  const signedMatchedDifference=signedMatchedDays.length ? round(signedMatchedDays.reduce((sum,day)=>sum+day.difference,0)) : null;
  const matchedDaysDifference=matchedDays.length ? round(matchedDays.reduce((sum,day)=>sum+day.difference,0)) : null;
  const difference = gatewayMiles === null || recordedMiles === null ? null : round(gatewayMiles - recordedMiles);
  const sourceIds = [...new Set(rows.map(originalKey).filter(Boolean))].sort();
  const periods = [...new Set(gatewayRows.map(row => {const r=mileagePeriod(row); return r.start+' / '+r.end;}))].sort();
  return {key:quarter, period, truck:selected, driverId, rows, groups:[...groups.values()].sort((a,b)=>a.truck.localeCompare(b.truck)||a.state.localeCompare(b.state)),
    gatewayRows, gatewayMiles, recordedMiles, difference, days, unassignedDates, missingDates, disputedDates, periods, dailyComparison, matchedDays, matchedDaysDifference, signedMatchedDays, signedMatchedDifference, conflicts, invalidRows, sourceIds, quarterEnded:Boolean(today && today > period.end)};
}

export async function quarterDistanceFingerprint(report) {
  // A matching total alone can mask changed source files, a changed state
  // split or offsetting corrections to two log days.
  const evidence = row => [originalKey(row), row.sourceSha256 || '', row.importKey || statementKey(row,'mileage'), row.truck || '', mileagePeriod(row), row.state || '',row.miles,row.provider || '',row.mileageBasis || ''];
  const sorted = rows => rows.map(row => JSON.stringify(evidence(row))).sort();
  const payload = [report.key, report.truck, report.driverId, sorted(report.rows), report.days, report.unassignedDates,
    sorted(report.invalidRows), report.conflicts.map(row=>sorted([row.incoming,...row.saved])).sort()];
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)));
  return Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
}

export function quarterComparisonCsv(report, notes = []) {
  const table = [['Truck','Driver ID','Quarter','Record','Date or period','Jurisdiction','Miles','Source or explanation']];
  function add(type,period,state,miles,detail) {
    table.push([report.truck,report.driverId,report.key,type,period,state,miles,detail]);
  }
  add('Vehicle gateway subtotal','','',report.gatewayMiles,'Imported vehicle reports');
  add('Recorded logbook subtotal','','',report.recordedMiles,'Dated entries with a single confirmed unit');
  add('Gateway minus recorded subtotal','','',report.difference,'Observed difference; source coverage may differ');
  for (const row of report.gatewayRows) {
    const p=mileagePeriod(row);
    add('Gateway',p.start+' / '+p.end,jurisdiction(row.state),numeric(row.miles),[row.provider,row.fileName,row.sourceSha256].filter(Boolean).join(' · '));
  }
  for (const day of report.days) add('Logbook',day.date,'',day.miles,day.conflict ? 'Source disagreement or invalid distance' : day.values.map(value=>value.source).join(', '));
  for (const day of report.dailyComparison) add('Daily source comparison',day.date,'',day.difference,'Gateway: '+(day.gatewayMiles ?? 'no dated entry')+' / recorded logbook: '+(day.recordedMiles ?? 'no attributable entry')+'; '+(day.signedSnapshotMileage ? 'signed snapshot agrees with explicit mileage' : 'signed mileage not confirmed')+'; dates as supplied by each source');
  if (report.matchedDays.length) add('Matched days net difference','','',report.matchedDaysDifference,report.matchedDays.length+' day(s) with both source values; compare individual differences');
  if (report.signedMatchedDays.length) add('Matched signed mileage snapshots','','',report.signedMatchedDifference,report.signedMatchedDays.length+' dated pairs with confirmed signed vs explicit daily mileage');
  for (const date of report.unassignedDates) add('Unattributed saved log day',date,'',null,'Truck unknown or multiple trucks; excluded');
  if (report.conflicts.length || report.invalidRows.length) add('Source review','','',null,report.conflicts.length+' conflicting groups; '+report.invalidRows.length+' invalid imported rows');
  for (const row of notes) add('Review note',new Date(row.createdAt).toISOString(),'',row.difference,[row.reason,row.reference,row.note,row.sourceFingerprint].join(' · '));
  const escape = value => {
    const s = String(value ?? '');
    const safe = typeof value !== 'number' && /^[\s]*[=+@-]/.test(s) ? "'"+s : s;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  return table.map(row=>row.map(escape).join(',')).join('\r\n');
}
