// One boundary is shared by two recorded statuses in the active driver's book.
// Day slices are storage boundaries. They are never evidence of additional duty.
import {dutyCoverageError,isRecordedDutyRow as recorded} from '../../core/timeline/coverageGuard.js';
import {addDaysToDayKey, getHomeTerminalTimeZone, homeTerminalDayKey, homeTerminalMinute} from '../../core/time/homeTerminalTime.js';

const DAY = 1440;
const statuses = new Set(['OFF','SB','D','ON']);
const labels = {OFF:'Off Duty',SB:'Sleeper Berth',D:'Driving',ON:'On Duty'};
const fail = error => ({ok:false,error});
const activeDriver = state => state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
const validDay = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
const offset = day => Date.parse(day) / 60000;
const dayMinute = position => ({day:new Date(position*60000).toISOString().slice(0,10),minute:position%DAY});
const special = r => String(r.specialMode || r.special_mode || 'none').toLowerCase() !== 'none';
const ordinaryDays = new Map();

function ordinaryDay(day, zone) {
  const key = day+' '+zone;
  if (!ordinaryDays.has(key)) {
    const midnight = d => {
      const desired = Date.parse(d);
      let instant = desired;
      for (let i=0; i<4; i++) {
        const date = new Date(instant);
        const actual = Date.parse(homeTerminalDayKey(date,zone)) + homeTerminalMinute(date,zone)*60000;
        if (actual===desired) return instant;
        instant += desired-actual;
      }
      return NaN;
    };
    if (ordinaryDays.size>2000) ordinaryDays.clear();
    ordinaryDays.set(key,midnight(addDaysToDayKey(day,1))-midnight(day)===86400000);
  }
  return ordinaryDays.get(key);
}

function continuousPieces(a,b) {
  if (!a || a.day===b.day || a.end!==b.start || a.row.status!==b.row.status ||
      special(a.row) || special(b.row)) return false;
  return (b.row.crossMidnightFromEventId===a.row.id && b.row.crossMidnightFromDay===a.day) ||
    (a.row.crossMidnightIntoEventId===b.row.id && a.row.crossMidnightIntoDay===b.day);
}

function activeGpsEvent(state, row) {
  // Overnight GPS sessions may retain their original trip startDay after the cursor advances.
  return state.gpsTrip?.status==='active' && state.gpsTrip.eventId===row.id;
}

function groupsFor(state, day, at) {
  const driver=activeDriver(state), zone=getHomeTerminalTimeZone(state), today=homeTerminalDayKey(at,zone);
  const groups=[], versions={};
  for (const key of [addDaysToDayKey(day,-1),day,addDaysToDayKey(day,1)]) {
    if (key>today || !ordinaryDay(key,zone)) continue;
    const stored=state.eventsByDay?.[key];
    if (!Array.isArray(stored)) continue;
    const rows=stored.filter(recorded).sort((a,b)=>a.startMin-b.startMin);
    const ids=new Set();
    if (rows.some((r,i)=>{
      const duplicate=ids.has(r.id);ids.add(r.id);
      return !r.id || duplicate || (r.driverId && r.driverId!==driver) || !statuses.has(r.status) ||
        !Number.isInteger(r.startMin) || !Number.isInteger(r.endMin) || r.startMin<0 ||
        r.endMin>DAY || r.endMin<=r.startMin || (i && rows[i-1].endMin>r.startMin);
    })) continue;
    const signature=state.signatureByDay?.[key];
    const history=[state.certifyStatus?.[key],signature?.signed,signature?.signedAt,signature?.certifiedFingerprint,
      state.routeLegsByDay?.[key],state.inspectionByDay?.[key]];
    const version={fixed:JSON.stringify([stored,...history])}, tail=rows.at(-1);
    const marker=state.currentStatus==='D'?state.manualDrivingSession:state.liveNonDrivingDuty;
    const markerDay=state.currentStatus==='D'?marker?.startDay:marker?.day;
    if (key===today && tail && !tail.paperLogEndV110315 && markerDay===key && marker.eventId===tail.id &&
        marker.status===tail.status && state.currentStatus===tail.status && marker.driverId===driver &&
        (tail.status!=='D' || marker.active===true)) {
      // A 30s autosave can extend an unrelated live tail while a historical
      // boundary sheet on today's graph is open. Compare its other fields
      // exactly and keep a monotonic lower bound for the recorded endpoint.
      version.tail=tail.id;
      version.end=tail.endMin;
      version.growing=JSON.stringify([stored.map(r=>r===tail?{...r,endMin:'open'}:r),...history]);
    }
    versions[key]=version;
    for (const row of rows) {
      const piece={row,day:key,start:offset(key)+row.startMin,end:offset(key)+row.endMin};
      if (continuousPieces(groups.at(-1)?.at(-1),piece)) groups.at(-1).push(piece);
      else groups.push([piece]);
    }
  }
  return {groups,versions,driver,zone,today};
}

function candidates(state,day,at) {
  if (!validDay(day)) return [];
  const {groups,versions,driver,zone,today}=groupsFor(state,day,at);
  const now=offset(today)+homeTerminalMinute(at,zone);
  const list=[];
  for (let i=1;i<groups.length;i++) {
    const left=groups[i-1], right=groups[i], l=left.at(-1), r=right[0];
    const minute=r.start-offset(day);
    if (l.end!==r.start || minute<0 || minute>DAY || r.start>now || l.row.status===r.row.status ||
        special(l.row) || special(r.row) || activeGpsEvent(state,l.row) || activeGpsEvent(state,r.row)) continue;
    const min=left[0].start+1, max=Math.min(right.at(-1).end-1,now);
    if (min>=max) continue;
    const a=dayMinute(min),b=dayMinute(max);
    const days=[...new Set([...left,...right].map(p=>p.day))];
    const parties=new Set([...left,...right].map(p=>p.row.id));
    const growing=days.map(d=>versions[d].growing && !parties.has(versions[d].tail));
    list.push({left,right,min,max,boundary:{
      id:JSON.stringify([l.day,l.row.id,r.day,r.row.id]),day,minute,leftStatus:l.row.status,rightStatus:r.row.status,
      minDay:a.day,minMinute:a.minute,maxDay:b.day,maxMinute:b.minute,driver,zone,
      expected:days.map((d,i)=>growing[i]?versions[d].growing:versions[d].fixed),
      tailEnds:days.map((d,i)=>growing[i]?versions[d].end:null)
    }});
  }
  return list;
}

export function getSharedDutyBoundaries(state,day,at=new Date()) {
  return candidates(state,day,at).map(item=>item.boundary);
}

// Only a plain continuation can disappear when a change is moved across midnight.
// Richer rows can have linked mileage, inspection, location or document evidence.
const plainFields = new Set(['id','status','startMin','endMin','source','driverId','specialMode','special_mode',
  'note','description','city','state','locationSource','crossMidnightContinuation','crossMidnightFromDay',
  'crossMidnightFromEventId','crossMidnightIntoDay','crossMidnightIntoEventId','recordedAt']);
function plain(row) {
  return !special(row) && Object.keys(row).every(key=>plainFields.has(key) ||
    (key==='reasons' && Array.isArray(row.reasons) && !row.reasons.length) ||
    (key==='loadLinkId' && row.loadLinkId===row.id) || (key==='manualMiles' && row.manualMiles===0) ||
    row[key]==null || row[key]==='' || row[key]===false) &&
    [row.note,row.description].every(v=>!v || [labels[row.status],row.status,'Sleeper','Driving started'].includes(v));
}
function referenced(state, ids, ignored) {
  const hasId=v=>typeof v==='string' && ids.has(v);
  const queue=[state.liveNonDrivingDuty,state.gpsTrip,state.manualDrivingSession,state.loadInfo,state.routeLegsByDay,
    state.inspectionByDay,state.formByDay,state.documents,state.documentsByDay,state.attachmentsByDay];
  for(const [day,events] of Object.entries(state.eventsByDay||{}))
    for(const row of Array.isArray(events)?events:[]) if (!ignored.has(JSON.stringify([day,row?.id]))) queue.push(row);
  while(queue.length) {
    const value=queue.pop();
    if (value && typeof value==='object') {
      for(const [k,v] of Object.entries(value)) {
        if (hasId(k) || hasId(v)) return true;
        if (v && typeof v==='object') queue.push(v);
      }
    }
  }
  return false;
}

function redistribute(state,group,start,end,updates,used) {
  const first=dayMinute(start).day, last=dayMinute(end-1).day;
  const byDay=new Map(group.map(p=>[p.day,p]));
  const kept=[], removed=group.filter(p=>p.day<first || p.day>last);
  if (removed.some(p=>!plain(p.row))) return 'This move would discard details on a dated entry. Review that entry in Edit.';
  if (removed.length) {
    const ignored=new Set(group.map(p=>JSON.stringify([p.day,p.row.id])));
    if (referenced(state,new Set(removed.map(p=>p.row.id)),ignored)) {
      return 'This move would remove a linked or active entry. Keep that entry on its recorded day.';
    }
  }
  for(let day=first;day<=last;day=addDaysToDayKey(day,1)) {
    const from=Math.max(0,start-offset(day)), to=Math.min(DAY,end-offset(day));
    const existing=byDay.get(day)?.row, adjacent=day<group[0].day?group[0].row:group.at(-1).row;
    if(existing) kept.push({day,original:existing,row:{...existing,startMin:from,endMin:to}});
    else {
      const baseId='boundary_'+encodeURIComponent(activeDriver(state))+'_'+encodeURIComponent(adjacent.id)+'_'+day;
      let id=baseId,n=1;
      while(used.has(id)) id=baseId+'_'+(++n);
      used.add(id);
      const row={id,status:adjacent.status,startMin:from,endMin:to,source:'manual',city:adjacent.city||'',
        state:adjacent.state||'',note:labels[adjacent.status],locationSource:'prior_status'};
      kept.push({day,row});
    }
  }
  for(const gone of removed) {
    const retained=gone.day<first?kept[0].row:kept.at(-1).row;
    for(const key of ['city','state','recordedAt']){
      const value=gone.row[key];
      if (value==null || value==='') continue;
      if(retained[key] && retained[key]!==value)
        return 'These dated entries have different recorded details. Review them before moving the change across midnight.';
      retained[key]=value;
    }
  }
  for(const [i,p] of kept.entries()) {
    const row=p.row, prev=kept[i-1], next=kept[i+1];
    if (!p.original && prev) Object.assign(row,{crossMidnightContinuation:true,crossMidnightFromDay:prev.day,crossMidnightFromEventId:prev.row.id});
    if (!p.original && next) Object.assign(row,{crossMidnightIntoDay:next.day,crossMidnightIntoEventId:next.row.id});
    if (removed.some(x=>x.day===row.crossMidnightFromDay && x.row.id===row.crossMidnightFromEventId)) {
      delete row.crossMidnightFromDay; delete row.crossMidnightFromEventId; delete row.crossMidnightContinuation;
    }
    if (removed.some(x=>x.day===row.crossMidnightIntoDay && x.row.id===row.crossMidnightIntoEventId)) {
      delete row.crossMidnightIntoDay;delete row.crossMidnightIntoEventId;
    }
    if (!p.original || JSON.stringify(p.original)!==JSON.stringify(row)) updates.push({day:p.day,id:row.id,row,prior:p.original});
  }
  for(const p of removed) updates.push({day:p.day,id:p.row.id,prior:p.row});
  return '';
}

function updateLinkedInspections(state,changes) {
  let inspections=state.inspectionByDay;
  for(const u of changes) {
    const inspection=inspections?.[u.day];
    if (inspection?.sourceEventId!==u.id || (inspection.sourceStartMin==null && inspection.sourceEndMin==null)) continue;
    // Auto-pretrip sets its actual completion at the beginning of the ON row.
    // Only its derived source end changes when the following Driving start moves.
    if (inspection.source!=='auto_on_duty_pretrip_event' || !u.prior || !u.row ||
        u.row.status!=='ON' || u.prior.startMin!==u.row.startMin ||
        inspection.sourceStartMin!==u.prior.startMin || inspection.sourceEndMin!==u.prior.endMin)
      return fail('This boundary is linked to a timed inspection. Review its source entry before changing the time.');
    inspections={...inspections,[u.day]:{...inspection,sourceEndMin:u.row.endMin}};
  }
  return {ok:true,inspections};
}

function proposed(state,command,at) {
  const {boundary,targetDay,targetMinute}=command||{};
  if (!boundary || !validDay(targetDay) || !Number.isInteger(targetMinute) || targetMinute<0 || targetMinute>=DAY)
    return fail('Choose a date and a valid time.');
  if (state.activeDay!==boundary.day || activeDriver(state)!==boundary.driver)
    return fail('The day or driver changed. Reopen the boundary.');
  const pair=candidates(state,boundary.day,at).find(p=>p.boundary.id===boundary.id);
  if (!pair || JSON.stringify(pair.boundary.expected)!==JSON.stringify(boundary.expected) || pair.boundary.zone!==boundary.zone ||
      !Array.isArray(boundary.tailEnds) || boundary.tailEnds.some((old,i)=>old!=null && pair.boundary.tailEnds[i]<old))
    return fail('The log changed. Reopen the boundary to review the latest entries.');
  const target=offset(targetDay)+targetMinute;
  if (target<pair.min || target>pair.max) return fail('Choose a time inside the two recorded statuses.');
  if (target===pair.right[0].start) return {ok:true,changed:false,changedDays:[],state};
  const changes=[], used=new Set([...pair.left,...pair.right].flatMap(p=>(state.eventsByDay[p.day]||[]).map(r=>r?.id)));
  const error=redistribute(state,pair.left,pair.left[0].start,target,changes,used) ||
    redistribute(state,pair.right,target,pair.right.at(-1).end,changes,used);
  if(error) return fail(error);
  const inspectionPlan=updateLinkedInspections(state,changes);
  if (!inspectionPlan.ok) return inspectionPlan;
  const changedDays=[...new Set(changes.map(u=>u.day))].sort(), eventsByDay={...state.eventsByDay};
  for(const day of changedDays) {
    const updates=new Map(changes.filter(u=>u.day===day).map(u=>[u.id,u]));
    const rows=(eventsByDay[day]||[]).flatMap(r=>{
      const u=updates.get(r?.id);
      if (!u || !u.prior || u.prior!==r) return [r];
      return u.row?[u.row]:[];
    });
    for(const u of updates.values()) if(!u.prior){
      const ix=rows.findIndex(r=>recorded(r) && r.startMin>u.row.startMin);
      rows.splice(ix<0?rows.length:ix,0,u.row);
    }
    const error=dutyCoverageError(eventsByDay[day]||[],rows);
    if(error) return fail(error);
    eventsByDay[day]=rows;
  }
  const changedStarts=new Map(changes.filter(u=>u.prior && u.row && u.prior.startMin!==u.row.startMin)
    .map(u=>[JSON.stringify([u.day,u.id]),u.row.startMin]));
  let routes=state.routeLegsByDay;
  for(const [day,legs] of Object.entries(routes||{})) {
    if(!Array.isArray(legs)) continue;
    const updated=legs.map(leg=>{
      let nextLeg=leg;
      for(const edge of ['pickup','delivery']){
        const start=changedStarts.get(JSON.stringify([leg[edge+'Day']||day,leg[edge+'EventId']]));
        if(start!=null && leg[edge+'Min']!==start) nextLeg={...nextLeg,[edge+'Min']:start};
      }
      return nextLeg;
    });
    if(updated.some((leg,i)=>leg!==legs[i])){
      routes={...routes,[day]:updated};
      if(!changedDays.includes(day)) return fail('This time is also linked to a route on another date. Review the linked route before moving it.');
    }
  }
  return {ok:true,changed:true,changedDays,changes,state:{...state,eventsByDay,
    ...(inspectionPlan.inspections && {inspectionByDay:inspectionPlan.inspections}),
    ...(routes && {routeLegsByDay:routes})}};
}

export function previewSharedDutyBoundary(state,command,at=new Date()) {
  return proposed(state,command,at);
}

export function applySharedDutyBoundary(state,command,at=new Date()) {
  const plan=proposed(state,command,at);
  if (!plan.ok || !plan.changed) return plan;
  const next=plan.state, history={...state.logbookEditHistoryByDay}, certifyStatus={...state.certifyStatus};
  const editedAt=at.toISOString(), driverId=activeDriver(state);
  const transactionId=JSON.stringify([driverId,command.boundary.id,command.targetDay,command.targetMinute,editedAt]);
  for(const day of plan.changedDays) {
    const changedIds=plan.changes.filter(c=>c.day===day).map(c=>c.id);
    history[day]=[...(history[day]||[]),{kind:'edit',source:'shared_duty_boundary',transactionId,editedAt,
      driverId,changedIds,targetId:changedIds[0],beforeEvents:structuredClone(state.eventsByDay[day]||[]),
      afterEvents:structuredClone(next.eventsByDay[day])}];
    if (state.signatureByDay?.[day]?.signed || certifyStatus[day]==='Certified') certifyStatus[day]='Needs Recertification';
  }
  return {...plan,state:{...next,logbookEditHistoryByDay:history,certifyStatus}};
}
