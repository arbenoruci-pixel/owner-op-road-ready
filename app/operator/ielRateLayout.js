// Review suggestions for the native IEL layout. Keep companion sheets, phone
// numbers in the carrier block and accounting instructions out of dispatch.
import {checkInInstants} from './detentionReminder.js';
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';

const clean=s=>String(s??'').trim().replace(/\s+/g,' ');
const unique=list=>[...new Set(list)];
const broker=/^Integrity Express Logistics(?:,? LLC)?$/i;
const heading=/^Rate Confirmation \(USD\)$/i;
const sheet=/^Carrier Info(?:rmation)? Sheet$/i;
const po=/^IEL PO\s*#\s*:?\s*(\d+)$/i;
const stopHead=/^Stop\s+(\d+)\s*[-–]\s*(.+)$/i;
const zones={CST:'America/Chicago',CDT:'America/Chicago',CT:'America/Chicago',
  EST:'America/New_York',EDT:'America/New_York',ET:'America/New_York',
  PST:'America/Los_Angeles',PDT:'America/Los_Angeles',PT:'America/Los_Angeles'};
function after(lines,label){
  const values=lines.flatMap((line,i)=>label.test(line)?[lines[i+1]||'']:[]);
  return values.length===1?values[0]:'';
}
function localTime(value,zone){
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{2}|20\d{2}) (\d{1,2}):([0-5]\d) (AM|PM)$/i.exec(value);
  if(!m||!zone||+m[4]<1||+m[4]>12)return null;
  const two=n=>String(n).padStart(2,'0');
  const wall='20'+m[3].slice(-2)+'-'+two(m[1])+'-'+two(m[2])+'T'+two(+m[4]%12+(/pm/i.test(m[6])?12:0))+':'+m[5];
  const candidates=checkInInstants(wall,zone);
  return candidates.length===1?{wall,at:candidates[0]}:null;
}
function parseStop(lines,head,last,warnings){
  const [,index,place]=head;
  const street=after(lines,/^Address$/i),city=after(lines,/^City\/State\/Zip$/i);
  const address=/^\d+\S* .+/.test(street)&&/^.+, [A-Z]{2} \d{5}(?:-\d{4})?$/i.test(city)?street+', '+city:'';
  const ref=lines.map(s=>s.match(/^(Pickup|Delivery) Number\s*:?\s+([\w.\/-]+)$/i)).filter(Boolean);
  const kinds=unique(ref.map(m=>m[1].toLowerCase()));
  const inferred=index==='1'?'pickup':last?'delivery':'';
  if(kinds.length>1||(inferred&&kinds.length&&kinds[0]!==inferred))return null;
  const kind=kinds[0]||inferred;
  const reference=ref.length===1&&ref[0][2]!=='-'?ref[0][2]:'';
  if(!kind)warnings.push('Choose pickup or delivery for stop '+index+'. The PDF does not label its type.');
  if(!address||ref.length>1)warnings.push('Verify the address and references at stop '+index+'.');
  const tz=after(lines,/^Timezone$/i).toUpperCase();
  const zone=Object.hasOwn(zones,tz)?zones[tz]:'';
  const start=after(lines,/^Start Date\/Time$/i),end=after(lines,/^End Date\/Time$/i);
  const mode=after(lines,/^FCFS\/APPT$/i).toUpperCase();
  const first=localTime(start,zone),finish=localTime(end,zone);
  const valid=first&&(end==='N/A'||(finish&&finish.at>=first.at));
  const schedule=[mode,start,end&&end!=='N/A'?'– '+end:'',tz].filter(Boolean).join(' ');
  // A window must never become a fixed appointment or a synthetic deadline.
  const fixed=mode==='APPT'&&valid&&(!finish||first.at===finish.at);
  if(!valid||!['APPT','FCFS'].includes(mode))warnings.push('Check the local time and time zone at stop '+index+'.');
  const notes=lines.indexOf('Instructions');
  const detail=notes>=0?lines.slice(notes+1).filter(t=>t!=='-').join(' '):'';
  if(detail.length>2000)warnings.push('Review all instructions for stop '+index+' in the original.');
  return {kind,chooseKind:!kind,place,address,reference,schedule,zone,
    wall:fixed?first.wall:'',at:fixed?first.at:'',detail:detail.length<=2000?detail:''};
}
export function parseIelRate(pages){
  const native=pages.map(p=>p.observations.filter(o=>o.source==='pdf-text-layer')
    .flatMap(o=>o.lines.map(l=>clean(l.text))).filter(Boolean));
  const first=native[0]||[],lines=native.flat();
  if(!first.some(t=>broker.test(t))||!first.some(t=>/^IEL PO\s*#/i.test(t)))return null;
  const bad=message=>({invalidDocument:true,identifiedRate:false,extraStops:[],warnings:[message]});
  if(lines.some(t=>sheet.test(t)))return bad('Carrier Info Sheet is for reference. Open the separate IEL Rate Confirmation (USD) to review carrier pay.');
  if(!first.some(t=>heading.test(t)))return null;
  const ids=unique(lines.flatMap((t,i)=>po.test(t)?[t.match(po)[1]]:
    /^IEL PO\s*#\s*:?$/i.test(t)?[lines[i+1]]:[]));
  if(ids.length!==1||!/^\d+$/.test(ids[0])||lines.filter(t=>heading.test(t)).length!==1||
    native.some(page=>!page.length)||!first.some(t=>/^Load Summary$/i.test(t)))
    return bad('Check all pages and IEL PO numbers. Select one complete IEL rate confirmation.');
  const warnings=[];
  const result={identifiedRate:true,invalidDocument:false,broker:'Integrity Express Logistics',
    loadNumber:ids[0],gross:'',extraStops:[],warnings};
  const header=first.slice(0,first.findIndex(t=>/^Load Summary$/i.test(t)));
  const emails=unique(header.map(t=>t.match(/^Email:\s*([\w.+-]+@intxlog\.com)$/i)?.[1]).filter(Boolean));
  if(emails.length===1&&!/^(?:accounting|billing|claims|payable|invoice|ap)@/i.test(emails[0]))result.brokerEmail=emails[0];
  const pay=first.findIndex(t=>/^Carrier Pay Information \(USD\)$/i.test(t));
  const totals=lines.flatMap((s,i)=>{
    const m=s.match(/^Total Carrier Rate \(USD\)(?:\s+(.+))?$/i);
    return m?[{i,amount:m[1]||lines[i+1]||''}]:[];
  });
  const total=totals[0];
  if(pay>=0&&totals.length===1&&total.i>pay&&total.i<first.length&&/^\$[\d,]+\.\d\d$/.test(total.amount)){
    try{
      const cents=parseUSDCents(total.amount);
      if(cents>0)result.gross=total.amount.slice(1).replaceAll(',','');
    }catch{/* Leave uncertain carrier pay blank. */}
  }
  if(!result.gross)warnings.push('Verify the total carrier rate in USD. Individual line amounts were skipped.');
  const temp=after(first,/^Temperature\/Units$/i);
  if(/^(?:Continuous Run|Start\/Stop|Cycle Sentry) -?\d+(?:\.\d+)? ?°?[FC]$/i.test(temp)){
    result.reeferInstructions=temp;
    warnings.push('Compare the reefer setting with the BOL and the special instructions.');
  }
  const notes=lines.findIndex(t=>/^Special Instructions$/i.test(t));
  const route=lines.slice(0,notes<0?lines.length:notes);
  const heads=route.flatMap((t,i)=>stopHead.test(t)?[{i,m:t.match(stopHead)}]:[]);
  if(heads.length<2||heads.length>48||heads.some(({m},i)=>+m[1]!==i+1)||
    route.filter(t=>/^Start Date\/Time$/i.test(t)).length!==heads.length||
    !first.includes('Pick Up')||!first.includes('Drop Off'))
    return bad('Check the complete numbered IEL route and page order before assignment.');
  const stops=heads.map(({i,m},j)=>parseStop(route.slice(i+1,heads[j+1]?.i),m,j===heads.length-1,warnings));
  if(stops.some(s=>!s))return bad('Conflicting IEL pickup and delivery references. Review the original stop order.');
  result.extraStops=stops.slice(1,-1);
  for(const s of [stops[0],stops.at(-1)]){
    const k=s.kind;
    result[k]=s.address;result[k+'Place']=s.place;result[k+'Window']=s.schedule;
    result[k+'At']=s.at;result[k+'Tz']=s.zone;result[k+'Instructions']=s.detail;
    result[k==='pickup'?'pu':'del']=s.reference;
  }
  if(notes>=0){
    const special=lines.slice(notes+1).join(' ');
    const marked=[...special.matchAll(/\*{3}\s*([^*]+?)\s*\*{3}/g)].map(m=>m[1]);
    if(marked.length&&marked.join('\n').length<=2000)result.steps=marked.join('\n');
    warnings.push('Check all special instructions, penalties, detention and POD terms in the original. Only highlighted instructions are suggested.');
  }
  return result;
}
