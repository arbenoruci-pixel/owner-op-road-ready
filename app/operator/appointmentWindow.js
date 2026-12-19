import {checkInInstants,localCheckInValue} from './detentionReminder.js';

// Read the start of a printed US window. Never supply a date from the device,
// assume midnight for a day-only FCFS stop, or convert a range end to a start.
const datePart = /(?:^|[^\d])(?:(20\d\d)-(\d{1,2})-(\d{1,2})|(\d{1,2})[\/-](\d{1,2})[\/-](20\d\d|\d{2}))(?!\d)/;
const clockPart = /^(?:(\d{1,2}):([0-5]\d)|(\d{1,2})([0-5]\d)|(\d{1,2})(?=\s*[ap]\.?m\.?\b))\s*([ap]\.?m\.?)?(?!\d)/i;
const zoneNames={ET:'America/New_York',CT:'America/Chicago',MT:'America/Denver',PT:'America/Los_Angeles',UTC:'UTC'};
const pad=n=>String(n).padStart(2,'0');
const validDay=day=>Number.isFinite(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
export function validStopZone(zone){
  if(!/^(?:America\/[A-Za-z_]+(?:\/[A-Za-z_]+)?|UTC)$/.test(zone))return false;
  try{new Intl.DateTimeFormat('en-US',{timeZone:zone});return true;}catch{return false;}
}
export function printedWindow(schedule){
  const value=String(schedule||'').trim();
  const date=value.match(datePart);
  let day='';
  if(date){
    const year=date[1]||date[6].padStart(4,'20');
    day=year+'-'+pad(date[2]||date[4])+'-'+pad(date[3]||date[5]);
    if(!validDay(day))return {invalid:true};
  }
  const rest=value.slice(date?date.index+date[0].length:0)
    .replace(/^(?:[\s,;:@|·–—-]|T(?=\d)|(?:at|by|from|between|FCFS|appt\.?|appointment|window)\b)*/i,'');
  const clock=rest.match(clockPart);
  if(!clock)return {day};
  let hour=Number(clock[1]||clock[3]||clock[5]);
  const suffix=clock[6]?.toLowerCase();
  if(suffix?(hour<1||hour>12):hour>23)return {day,invalid:true};
  if(suffix)hour=hour%12+(suffix.startsWith('p')?12:0);
  const tail=rest.slice(clock[0].length);
  // "8:00–10:00 PM" does not establish the first meridiem.
  if(!suffix&&/^\s*(?:[-–—]|to\b)\s*\d{1,2}(?::?\d\d)?\s*[ap]\.?m\b/i.test(tail))return {day,uncertain:true};
  const label=tail.match(/^\s*\(?(UTC|[ECMP](?:[DS])?T)\b/i)?.[1]?.toUpperCase();
  const zone=label&&zoneNames[label.replace(/[DS]/,'')];
  const time=pad(hour)+':'+(clock[2]||clock[4]||'00');
  return {day,time,wall:day?day+'T'+time:'',zone,label};
}

export function pickupWindowDay(load){
  const pickup=load.steps?.find?.(s=>/^pick[ -]?up(?:\s*#?\s*\d+)?$/i.test((s?.kind||s?.type||s?.title?.split(/[·|]/)[0]||'').trim()));
  return printedWindow(pickup?.schedule||load.pickup_window).day||'';
}

export function appointmentMatches(printed,at,zone){
  if(printed.invalid||printed.uncertain||!validStopZone(zone))return false;
  const local=localCheckInValue(at,zone);
  if((printed.day && local.slice(0,10)!==printed.day) || (printed.time && local.slice(11)!==printed.time))return false;
  if(printed.zone && localCheckInValue(at,printed.zone)!==local)return false;
  if(printed.label?.length===3&&printed.label!=='UTC'){
    const abbr=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'short'}).formatToParts(new Date(at)).find(p=>p.type==='timeZoneName')?.value;
    if(abbr!==printed.label)return false;
  }
  return true;
}

// Exact single-instant conversion. A missing wall clock is allowed for a date
// or FCFS window. A repeated fall hour still needs an explicit offset in edits.
export function localAppointment(schedule,wall,zone,label){
  const printed=printedWindow(schedule);
  if(printed.invalid||printed.uncertain)throw Error('Check the printed date, AM/PM and time for '+label+'.');
  zone=zone||printed.zone||null;
  if(zone&&!validStopZone(zone))throw Error('Choose the local time zone for '+label+'.');
  wall=wall||printed.wall;
  if(!wall)return {zone,at:null};
  if(!zone)throw Error('Choose the local time zone for '+label+'.');
  const times=checkInInstants(wall,zone);
  if(times.length!==1)throw Error('Check the clock change for '+label+'. Confirm the exact stop time.');
  if(!appointmentMatches(printed,times[0],zone))throw Error('Check the printed window, appointment and time zone for '+label+'.');
  return {zone,at:times[0]};
}

export function validateEditedTime(fields,original,label){
  const at=fields.at||null;
  const zone=fields.zone||null;
  if(zone&&!validStopZone(zone))throw Error('Choose the local time zone for '+label+'.');
  if(!at){
    const result=localAppointment(fields.schedule,'',zone,label);
    if(result.at && original.at && !fields.at && fields.schedule===original.schedule)
      throw Error('Update the printed window too when clearing the appointment for '+label+'.');
    return result;
  }
  if(!zone)throw Error('Choose the local time zone for '+label+'.');
  const iso=at.match(/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i);
  if(!iso||!validDay(iso[1])||!Number.isFinite(Date.parse(at)))throw Error('Enter the appointment with its UTC offset or Z.');
  if(!appointmentMatches(printedWindow(fields.schedule),at,zone))throw Error('Check the printed window, appointment and time zone for '+label+'.');
  return {at,zone};
}

export function checkStopOrder(route){
  let prev=null;
  for(const stop of route){
    if(!stop.at)continue;
    const ms=Date.parse(stop.at);
    if(!Number.isFinite(ms)||prev!==null&&ms<prev)throw Error('Check the appointment times and stop order.');
    prev=ms;
  }
}
