// Read only: reconcile a tractor's dated trip segments against corroborated personal driving totals.
import {mileagePeriod, quarterPeriod} from './core.js';
import {officerSignedFingerprint} from './officerSimulation.js';

const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
const nameKey = value => clean(value).toLowerCase();
const unitKey = value => clean(value).replace(/^#\s*/, '').toUpperCase();
const usableUnit = value => value && !/^(?:unknown|none|not set|n\/a|truck not set)$/i.test(value);
const unique = values => [...new Set(values.filter(Boolean))];
const driving = event => /^(?:D|DRIVING)$/i.test(clean(event?.status));
const finiteMiles = value => value !== null && value !== undefined && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean(value)) && Number.isFinite(Number(value)) ? Number(value) : null;
const rounded = value => Math.round(value * 1000000) / 1000000;
const stable = value => value === null || typeof value !== 'object' ? JSON.stringify(value) :
  Array.isArray(value) ? '[' + value.map(stable).join(',') + ']' : '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';

function booksByDriver(state) {
  const active = state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  const saved = state.teamLogbooksByDriverId || {};
  const roster = new Map((state.teamDrivers || []).map(d => [d.id,d.name]));
  return unique([active,...roster.keys(),...Object.keys(saved)]).map(id => ({
    id, name:roster.get(id) || (id === active ? state.driverProfile?.name : ''),
    book:id === active ? state : saved[id] || {}, other:id === active ? saved[id] : null,
  }));
}

function daySource(driver,date) {
  const book = driver.book, sig = book.signatureByDay?.[date] || {}, content = sig.certifiedContent || {};
  const form = content.form || {}, dayForm = content.dayForm || {}, context = sig.certificationContext || {};
  const rawForm = book.formByDay?.[date] || {}, rawEvents = book.eventsByDay?.[date];
  const events = Array.isArray(content.events) ? content.events : [];
  const units = unique([form.truck,dayForm.truck,context.form?.truck,context.profileAtBackup?.unit,rawForm.truck,
    ...[...events,...(Array.isArray(rawEvents) ? rawEvents : [])].map(e => e?.truck || e?.truckNo || e?.unitNumber)].map(unitKey).filter(usableUnit));
  const own = clean(form.driver || dayForm.driver || sig.driverName || driver.name);
  const partner = clean(form.coDrivers || dayForm.coDrivers || rawForm.coDrivers);
  const hasPartner = partner && !/^(none|no co-?drivers?|n\/a)$/i.test(partner);
  return {driver,book,sig,content,form,dayForm,context,events,rawEvents,units,own,hasPartner,partner:hasPartner ? partner : ''};
}

function resolveName(name, sources) {
  const key = nameKey(name);
  if (!key) return '';
  const identities = row => [nameKey(row.own),nameKey(row.driver.name)].filter(Boolean);
  const matches = sources.filter(row => identities(row).some(value => value === key || (!/\s/.test(key) && value.split(' ')[0] === key)));
  return matches.length === 1 ? matches[0].driver.id : '';
}

function driveIntervals(events) {
  return events.filter(driving).map(event => ({
    from:event.startMin, to:event.endMin, miles:finiteMiles(event.manualMiles),
  })).sort((a,b) => a.from-b.from || a.to-b.to);
}
function overlaps(ranges) {
  const ordered=[...ranges].sort((a,b) => a.from-b.from || a.to-b.to);
  return ordered.some((current,i) => i > 0 && current.from < ordered[i-1].to);
}

function checkPersonal(source,sources,partnerId,truck,date) {
  const {driver,book,sig,content,form,dayForm,context,events,rawEvents,units,own}=source;
  const unavailable = message => ({error:message,driverId:driver.id,name:own,miles:null});
  if (!sig.signed || book.certifyStatus?.[date] !== 'Certified' || sig.needsRecertification || sig.changedAfterSignAt) return unavailable('A driver has no current certified day.');
  if (content.day !== date || content.version !== 1 || !Array.isArray(content.events) || !sig.certifiedFingerprint ||
      officerSignedFingerprint(content) !== sig.certifiedFingerprint) return unavailable('A driver’s signed source or fingerprint could not be verified.');
  const otherSig=driver.other?.signatureByDay?.[date];
  if (otherSig?.signed && (otherSig.needsRecertification || otherSig.changedAfterSignAt || otherSig.certifiedFingerprint !== sig.certifiedFingerprint || stable(otherSig.certifiedContent) !== stable(content))) return unavailable('Two saved copies disagree about a driver’s signed day.');
  if (!usableUnit(unitKey(form.truck)) || units.length !== 1 || units[0] !== truck) return unavailable('The dated tractor assignment is missing or inconsistent.');
  if (!form.driver || unique([form.driver,dayForm.driver,context.form?.driver,sig.driverName]).some(value => resolveName(value,sources) !== driver.id)) return unavailable('The signed driver identity is ambiguous.');
  if (!form.coDrivers || unique([form.coDrivers,dayForm.coDrivers,context.form?.coDrivers]).some(value => resolveName(value,sources) !== partnerId)) return unavailable('The two signed forms do not identify each other as co-drivers.');
  const zones=unique([content.homeTimezone,context.homeTimezone].map(clean));
  if (zones.length !== 1) return unavailable('The signed home-terminal time zone is missing or inconsistent.');
  const total=finiteMiles(content.miles), explicit=finiteMiles(book.manualMilesByDay?.[date]);
  if (total === null || explicit !== total) return unavailable('The signed total and saved driver mileage disagree or one is missing.');
  if (!events.length || events.some(e => !e || !Number.isInteger(e.startMin) || !Number.isInteger(e.endMin) ||
      e.startMin < 0 || e.endMin > 1440 || e.startMin >= e.endMin || !clean(e.status))) return unavailable('A signed duty interval is missing or incomplete.');
  if (events.some(event => event.specialMode && clean(event.specialMode).toUpperCase() !== 'NONE')) return unavailable('Review special driving categories against the dated vehicle source.');
  const windows=driveIntervals(events);
  if (windows.some(r=>r.miles===null) || events.some(e=> !driving(e) && finiteMiles(e.manualMiles)>0) ||
      overlaps(events.map(e=>({from:e.startMin,to:e.endMin}))) || rounded(windows.reduce((sum,r)=>sum+(r.miles??0),0)) !== total)
    return unavailable('A signed daily total disagrees with the driver’s own duty intervals.');
  // Fresh edits must not silently validate old signed evidence, even before recertification runs.
  if (Array.isArray(rawEvents) && stable(driveIntervals(rawEvents)) !== stable(windows)) return unavailable('Current driving intervals differ from the signed source.');
  return {driverId:driver.id,name:own,miles:total,signatureRef:sig.certifiedFingerprint,timezone:zones[0],windows};
}

function localClockIsUnambiguous(date, timezone) {
  // A repeated wall-clock minute on a fall-back day cannot be disambiguated by startMin alone.
  try {
    const fmt=new Intl.DateTimeFormat('en-US',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',timeZoneName:'shortOffset'});
    const offsets = new Set(), anchor = Date.parse(date+'T00:00:00Z');
    for (let h=-12; h<=36; h++) {
      const parts=Object.fromEntries(fmt.formatToParts(anchor+h*3600000).map(p=>[p.type,p.value]));
      if (parts.year+'-'+parts.month+'-'+parts.day === date) offsets.add(parts.timeZoneName);
    }
    return offsets.size === 1;
  } catch {return false;}
}

export function quarterTeamMileage({state={},report={}} = {}) {
  const truck=unitKey(report.truck), driverId=report.driverId;
  const result={days:[],confirmedDays:[],reviewDays:[]};
  if (!truck || !driverId || !/^\d{4}-Q[1-4]$/.test(report.key)) return result;
  const drivers=booksByDriver(state), period=quarterPeriod(report.key);
  const dates=unique(drivers.flatMap(d => [...Object.keys(d.book.signatureByDay || {}),...Object.keys(d.book.formByDay || {})]))
    .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date>=period.start && date<=period.end).sort();
  const daily = new Map((report.dailyComparison || []).map(day=>[day.date,day]));
  for (const date of dates) {
    const sources=drivers.map(driver => daySource(driver,date));
    const own=sources.find(s=>s.driver.id===driverId);
    if (!own) continue;
    const others=sources.filter(s=>s!==own && s.units.includes(truck));
    const incoming=others.filter(s=>s.hasPartner && resolveName(s.partner,sources)===driverId);
    const relevant=own.units.includes(truck) && (own.hasPartner || others.some(s=>s.sig.signed && s.events.some(driving)));
    if (!relevant && !incoming.length) continue;
    const partnerId=resolveName(own.partner,sources);
    const partner=sources.find(s=>s.driver.id===partnerId && s!==own) || incoming[0];
    const gatewayMiles=daily.get(date)?.gatewayMiles ?? null;
    const row={date,status:'review',members:[],driverNames:[own.own,partner?.own || own.partner].filter(Boolean),driverMiles:[],
      teamMiles:null,gatewayMiles,difference:null,sourceKey:'',gatewayDayAligned:false,logTimezone:'',gatewayTimezone:'',reason:''};
    const members=partner ? [checkPersonal(own,sources,partner.driver.id,truck,date),checkPersonal(partner,sources,driverId,truck,date)] : [];
    const zones=unique(members.map(m=>m.timezone));
    if (!partner) row.reason='A named co-driver’s signed day is missing or its identity is ambiguous.';
    else if (others.some(s => s!==partner && s.sig.signed && s.events.some(driving))) row.reason='Another driver also has a driving record on this tractor and date.';
    else if (members.some(m=>m.error)) row.reason=members.find(m=>m.error).error;
    else if (zones.length!==1 || !localClockIsUnambiguous(date,zones[0])) row.reason='The drivers’ day boundaries or time offsets cannot be aligned.';
    else if (overlaps(members.flatMap(m=>m.windows))) row.reason='The two drivers’ signed driving intervals overlap.';
    else {
      row.status='verified'; row.logTimezone=zones[0];
      row.members=members.map(({driverId,name,miles,signatureRef})=>({driverId,name,miles,signatureRef}));
      row.driverMiles=members.map(m=>m.miles); row.teamMiles=rounded(row.driverMiles.reduce((a,b)=>a+b,0));
      const gatewayRecords=(report.gatewayRows || []).filter(r=>{const p=mileagePeriod(r); return !p.aggregate && p.start===date && unitKey(r.truck)===truck;});
      const gatewayZones=unique(gatewayRecords.map(r=>clean(r.timezone)));
      const unknownZone=!gatewayRecords.length || gatewayRecords.some(r=>!clean(r.timezone));
      row.gatewayTimezone=gatewayZones.join(', ');
      row.gatewayDayAligned=!unknownZone && gatewayZones.length===1 && gatewayZones[0]===row.logTimezone;
      const incompatibleTime=gatewayZones.some(z=>z!==row.logTimezone);
      const sourceIssue=(report.invalidRows || []).some(r=>!r.date || mileagePeriod(r).start===date) ||
        (report.conflicts || []).some(c=>[c.incoming,...(c.saved||[])].filter(Boolean).some(r=>{ const p=mileagePeriod(r); return !p.start || (p.start<=date && p.end>=date); }));
      if (gatewayMiles!==null && !incompatibleTime && !sourceIssue) row.difference=rounded(gatewayMiles-row.teamMiles);
      row.reason=sourceIssue ? 'Conflicting gateway records need review.' : gatewayMiles===null ? 'There is no dated gateway total for this day.' :
        incompatibleTime ? 'The gateway and driver records use different day boundaries.' : row.gatewayDayAligned ?
        'Both signed driver totals match their separate driving intervals.' : 'Same printed date. The gateway time zone is unconfirmed.';
      row.sourceKey=stable([date,truck,members.map(m=>[m.driverId,m.miles,m.signatureRef,m.timezone,m.windows]),row.gatewayTimezone,row.gatewayDayAligned]);
    }
    result.days.push(row); (row.status==='verified' ? result.confirmedDays : result.reviewDays).push(row);
  }
  return result;
}
