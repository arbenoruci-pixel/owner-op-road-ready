import {quarterPeriod} from './core.js';
import {auditTruckKey} from './truckAuditInventory.js';

const dayMs = 86_400_000;
const section = 'https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-395/subpart-A/section-395.3';
const logsRule = 'https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-395/subpart-A/section-395.8';
const dateOf = n => new Date(n * dayMs).toISOString().slice(0,10);
const indexOf = date => Date.parse(date + 'T00:00:00Z') / dayMs;
const canonicalName = value => String(value || '').trim().replace(/\s+/g,' ').toUpperCase();
const statuses = new Set(['D','ON','OFF','SB']);
const exceptionText = /\b(?:adverse (?:driving|conditions)|split (?:sleeper|berth|rest)|sleeper (?:berth )?split|short[- ]haul|16[- ]hour (?:exception|exemption)|emergency (?:declaration|relief|exemption)|agricultural exemption|HOS exemption|hours of service relief)\b/i;
const table = {
  drive: ['11-hour driving limit', '49 CFR 395.3(a)(3)(i)'],
  window: ['14-hour driving window', '49 CFR 395.3(a)(2)'],
  interruption: ['30-minute driving interruption', '49 CFR 395.3(a)(3)(ii)'],
  cycle: ['Cumulative on-duty limit', '49 CFR 395.3(b)–(c)'],
};
const minutes = value => Math.floor(value/60)+'h '+value%60+'m';
const minuteLabel = value => String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');

// This is the saved certification v1 serializer. Its fingerprint is checked
// against the frozen payload itself; display timelines and edits are never filled in.
function stable(value) {
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '['+value.map(stable).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}';
}
function digest(value) {
  let hash=2166136261;
  for (const c of value) hash=Math.imul(hash ^ c.charCodeAt(0),16777619)>>>0;
  return hash.toString(16).padStart(8,'0');
}
export function officerSignedFingerprint(content) {
  return 'rods-110.1.0-'+digest(stable(content));
}
function ordinaryLocalDay(day,zone,formats) {
  if (!zone) return false;
  try {
    if (!formats.has(zone)) formats.set(zone,new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'longOffset'}));
    const f=formats.get(zone);
    const offsetAt = hour => f.formatToParts(new Date(day*dayMs+hour*3_600_000)).find(p=>p.type==='timeZoneName')?.value;
    // Covers the local day's US clock change. Do not interpolate the repeated
    // or missing hour from a map of 0..1440 wall-clock minutes.
    return offsetAt(0)===offsetAt(24);
  } catch { return false; }
}
function inspectDay(book,date,name,formats) {
  const sig=book.signatureByDay?.[date], content=sig?.certifiedContent;
  const form=content?.form || {};
  const units=new Set([form.truck,content?.dayForm?.truck,sig?.certificationContext?.form?.truck,book.formByDay?.[date]?.truck].map(auditTruckKey).filter(Boolean));
  const day={date,unit:units.size===1 ? [...units][0] : '',units,zone:content?.homeTimezone || '',sig:sig?.certifiedFingerprint || '',
    events:[],reason:'',signed:false,exception:false,splitPeriods:[]};
  const invalid=reason=>({...day,signed:false,events:[],reason});
  if (!sig?.signed || book.certifyStatus?.[date]!=='Certified' || sig.needsRecertification || sig.changedAfterSignAt) {
    return invalid('A current driver certification is needed for this saved day.');
  }
  if (content?.day!==date || content.version!==1 || !Array.isArray(content.events) ||
      day.sig!==officerSignedFingerprint(content)) return invalid('The original signed event snapshot could not be verified.');
  if (!name || canonicalName(form.driver)!==name) return invalid('The signed driver name could not be matched to the selected driver.');
  // A mutable day form alone cannot attach saved duty to a vehicle.
  const signedUnit=auditTruckKey(form.truck || content.dayForm?.truck);
  if (!signedUnit || !day.unit || day.unit!==signedUnit) return invalid('The signed truck is missing or the truck references disagree.');
  if (!ordinaryLocalDay(indexOf(date),day.zone,formats)) return invalid('Check the home-terminal timezone and elapsed time on this date against timestamped records.');
  let cursor=0;
  day.signed=true;
  for (const row of [...content.events].sort((a,b)=>(a?.startMin??0)-(b?.startMin??0))) {
    if (!row || !statuses.has(row.status) || !Number.isInteger(row.startMin) || !Number.isInteger(row.endMin) ||
        row.startMin<0 || row.endMin>1440 || row.endMin<=row.startMin || row.startMin<cursor ||
        row.specialMode && row.specialMode!=='NONE' || row.syntheticCoverage || row.displayOnly) {
      return invalid('The signed day contains overlapping, invalid or special-duty intervals; review the original event times.');
    }
    if (row.startMin!==cursor) day.reason='The signed day has uncovered minutes; clocks restart at each gap.';
    day.exception ||= exceptionText.test([row.note,row.description].join(' '));
    day.events.push(row);cursor=row.endMin;
  }
  if (cursor!==1440) day.reason='The signed day has uncovered minutes; clocks restart at each gap.';
  return day;
}
// Either OFF or SB can be the shorter portion. Keep a rest block intact
// across midnight so a complete overnight rest is not flagged as a split.
function flagPotentialSplitPeriods(days) {
  let first=null, last=null, zone='', affected=[];
  function finish() {
    if (first!==null && last-first>=120 && last-first<600) {
      for (const day of affected) day.splitPeriods.push({start:first,end:last});
    }
    first=null;last=null;affected=[];
  }
  for (const [index,day] of days) {
    for (const row of day.events) {
      const start=index*1440+row.startMin, end=index*1440+row.endMin;
      if (start!==last || zone!==day.zone || !['OFF','SB'].includes(row.status)) finish();
      if (!['OFF','SB'].includes(row.status)) continue;
      if (first===null) first=start;
      if (affected.at(-1)!==day) affected.push(day);
      last=end;zone=day.zone;
    }
  }
  finish();
}
function freshClocks(at) {
  return {blockStart:at, shiftStart:null, drive:0, breakDrive:0, resting:0, nonDriving:0, cycleWork:[], restart:null};
}
function scopeRule(code) { return table[code] || ['Signed duty evidence','49 CFR 395.8']; }

export function runOfficerSimulation({state={},driverId='',truck='',quarter,today,asOf=new Date(),standardRulesConfirmed=false,cycle=''}={}) {
  const period=quarterPeriod(quarter), selected=auditTruckKey(truck);
  const active=state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
  const book=driverId===active ? state : state.teamLogbooksByDriverId?.[driverId] || {};
  const named=state.teamDrivers?.find(d=>d.id===driverId)?.name || book.driverProfile?.name || book.driver?.name;
  const name=canonicalName(named), start=indexOf(period.start);
  const defaultZone=book.homeTerminalTimeZone || state.homeTerminalTimeZone || 'America/New_York';
  const zoneDates=new Map();
  const localDate=zone=>{
    if (!zoneDates.has(zone)) {
      try {zoneDates.set(zone,new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(asOf));}
      catch {zoneDates.set(zone,'');}
    }
    return zoneDates.get(zone);
  };
  const homeToday=localDate(defaultZone);
  const current=today && (!homeToday || today<homeToday) ? today : homeToday;
  const finish=Math.min(indexOf(period.end),indexOf(current)-1);
  const findings=[], days=new Map(),formats=new Map(),limits=[];
  const coverage={signedDays:0,reviewDays:0,missingDates:[],lookbackDays:0};
  const calendarDays=Math.max(0,finish-start+1);
  const output={findings,checkedDays:0,scopeDays:0,calendarDays,coverage,limits,period};
  if (!driverId || !selected || !Number.isFinite(finish)) {limits.push('Choose a driver, truck and quarter.');return output;}
  const cycleSpec=cycle==='60/7' ? [7,3600] : cycle==='70/8' ? [8,4200] : null;
  if (!standardRulesConfirmed) limits.push('A limit crossing needs confirmation that the ordinary interstate property rules apply to these dates. Review applicable exceptions.');
  if (!cycleSpec) limits.push('The 60-hour/7-day or 70-hour/8-day cycle must be selected to check cumulative on-duty limits.');
  const hasRecord = date => Boolean(book.signatureByDay?.[date] || book.eventsByDay?.[date]?.length || book.formByDay?.[date]);
  for (let i=start-8;i<=finish;i++) {
    const date=dateOf(i);
    if (!hasRecord(date)) { if(i>=start) coverage.missingDates.push(date); continue; }
    const historicZone=book.signatureByDay?.[date]?.certifiedContent?.homeTimezone;
    if (historicZone && localDate(historicZone) && date>=localDate(historicZone)) continue;
    const day=inspectDay(book,date,name,formats);days.set(i,day);
    if (i<start) {if (day.signed && !day.reason) coverage.lookbackDays++; continue;}
    if (!day.units.size) coverage.missingDates.push(date);
    if (!day.units.has(selected)) continue;
    output.scopeDays++;
    if (day.signed) coverage.signedDays++;
    if (day.reason) coverage.reviewDays++; else output.checkedDays++;
  }
  // One completed next-quarter day can establish the extent of a rest at
  // the quarter boundary. Findings remain strictly inside the selected quarter.
  const nextDate=dateOf(finish+1), nextZone=book.signatureByDay?.[nextDate]?.certifiedContent?.homeTimezone;
  if (finish+1<indexOf(current) && hasRecord(nextDate) && (!nextZone || nextDate<localDate(nextZone))) {
    days.set(finish+1,inspectDay(book,nextDate,name,formats));
  }
  flagPotentialSplitPeriods(days);
  function finding(day,code,title,detail,severity,startMin=null,endMin=null,source=[]) {
    const [,rule]=scopeRule(code), id=[driverId,selected,day.date,code,startMin??''].join('|');
    findings.push({id,code,date:day.date,severity,title,detail,rule,sourceUrl:table[code]?section:logsRule,
      eventId:'',startMin,endMin,fingerprint:digest(JSON.stringify([id,source,day.sig,detail,severity,cycle,standardRulesConfirmed])),
      actionLabel:'Review saved day'});
  }
  let clocks=null, lastEnd=null,lastZone='', unknownShift=false, unknownCycle=false;
  for (const [i,day] of days) {
    if (i>finish) break;
    const inScope=i>=start && day.units.has(selected);
    if (inScope && day.reason) finding(day,'records','Review duty record',day.reason,'review',null,null);
    // Explicitly discarded or unsigned days form a gap and cannot carry a clock.
    if (!day.signed || !day.events.length) {clocks=null;continue;}
    const adjacent=[days.get(i-1),day,days.get(i+1)];
    for (const e of day.events) {
      const at=i*1440+e.startMin, end=i*1440+e.endMin, span=end-at;
      if (!clocks || at!==lastEnd || day.zone!==lastZone) clocks=freshClocks(at);
      lastEnd=end;lastZone=day.zone;
      const c=clocks, isRest=e.status==='OFF'||e.status==='SB';
      if (e.status!=='D') {c.nonDriving+=span;if(c.nonDriving>=30)c.breakDrive=0;}
      const priorRest=c.resting;
      if(isRest) {
        c.resting+=span;
        if(c.resting>=600){c.shiftStart=null;c.drive=0;}
        if(c.resting>=2040){c.cycleWork=[];c.restart=end;}
        continue;
      }
      if(c.shiftStart===null && priorRest>=600) c.shiftStart=at;
      c.resting=0;
      if(inScope && c.shiftStart===null) unknownShift=true;
      const earliest=cycleSpec?(i-cycleSpec[0]+1)*1440:at;
      c.cycleWork=c.cycleWork.filter(item=>item.end>earliest);
      if(e.status==='D') {
        function exceed(code,atLimit,explanation) {
          if (!inScope || day.unit!==selected || end<=atLimit) return;
          const from=Math.max(at,atLimit)-i*1440;
          const checkSplit=(code==='drive'||code==='window') && Array.from(days.values()).some(d=>
            d.splitPeriods.some(rest=>rest.start>=c.shiftStart && rest.end<=at));
          const possibleException=adjacent.some(x=>x?.exception);
          const severity=standardRulesConfirmed===true && !checkSplit && !possibleException ? 'violation':'review';
          const evidenceStart=code==='cycle'?earliest:c.blockStart;
          const source=Array.from(days.entries()).filter(([ix])=>ix<=i && (ix+1)*1440>evidenceStart).map(([,d])=>[d.date,d.sig]);
          const detail=explanation+' Driving recorded '+minuteLabel(from)+'–'+minuteLabel(e.endMin)+' '+day.zone+'.'+
            (checkSplit?' Verify a possible split-sleeper calculation.':'')+(possibleException?' An exception is mentioned in the surrounding log.':'');
          finding(day,code,scopeRule(code)[0],detail,severity,from,e.endMin,source);
        }
        if (c.shiftStart!==null) {
          exceed('drive',at+Math.max(0,660-c.drive),'Accumulated driving at the end of this interval: '+minutes(c.drive+span)+'.');
          exceed('window',c.shiftStart+840,'Elapsed since the start of this shift at interval end: '+minutes(end-c.shiftStart)+'.');
        }
        exceed('interruption',at+Math.max(0,480-c.breakDrive),'Recorded driving since the last observed 30-minute interruption, or the start of continuous evidence: '+minutes(c.breakDrive+span)+'.');
        if(cycleSpec) {
          if(c.blockStart<=earliest || c.restart!==null) {
            const work=c.cycleWork.reduce((total,item)=>total+item.end-Math.max(item.start,earliest),0);
            exceed('cycle',at+Math.max(0,cycleSpec[1]-work),'On-duty time at interval end: '+minutes(work+span)+' on the '+cycle+' cycle.');
          } else if(inScope) unknownCycle=true;
        }
        c.breakDrive+=span;c.nonDriving=0;c.drive+=span;
      }
      c.cycleWork.push({start:at,end});
    }
  }
  if (unknownShift) limits.push('Some shift starts lack a continuous signed 10-hour rest. The 11-hour and 14-hour checks skip those intervals.');
  if (unknownCycle) limits.push('Some cycle checks need the preceding signed duty days or a documented 34-hour restart.');
  if (coverage.missingDates.length) limits.push('Dates with no attributable saved day do not establish a duty violation.');
  return output;
}
