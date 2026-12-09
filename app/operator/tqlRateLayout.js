// TQL sends the price and the street addresses on separate documents. Only
// combine their fields when every printed TQL PO identifies the same load.
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';
import {rateHeading} from '../../packages/smart-reader-core/src/rateVocabulary.js';

const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
const unique=values=>[...new Set(values.filter(Boolean))];
const only=values=>{const list=unique(values);return list.length===1?list[0]:'';};
const rateTitle=/^TQL RATE CONFIRMATION FOR P\.?O\.?\s*#\s*(\d{5,12})$/i;
const cdiTitle=/^DRIVER\s*\/\s*CARRIER INFORMATION SHEET\s+TQL P\.?O\.?\s*#\s*(\d{5,12})$/i;
const poLabel=/^TQL P\.?O\.?\s*#\s*(\d{5,12})$/i;
const date=/^\d{1,2}\/\d{1,2}\/20\d\d$/;
const pending=/\b(?:need(?:s)? to (?:set|schedule)|tbd|to be (?:set|scheduled|confirmed)|pending|not (?:set|scheduled|confirmed))\b/i;
const cityStateZip=/^(.+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/;

function readings(pages){
  return pages.flatMap((p,i)=>(p.observations||[]).map(o=>({
    number:p.number??i+1,source:o.source,
    lines:(o.lines||[]).map(l=>({...l,text:o.source==='pdf-text-layer'||l.confidence>=.88?clean(l.text):''})),
  })));
}

export function tqlPacketIdentity(pages){
  const all=readings(pages).flatMap(p=>p.lines.map(l=>l.text));
  const titles=all.filter(s=>/^(?:TQL RATE CONFIRMATION FOR|DRIVER\s*\/\s*CARRIER INFORMATION SHEET\b)/i.test(s));
  if(!titles.length)return null;
  const ids=unique(all.map(s=>(s.match(rateTitle)||s.match(cdiTitle)||s.match(poLabel))?.[1]));
  const foreign=all.some(s=>rateHeading.test(s)&&!rateTitle.test(s)||
    /^(?:(?:freight |tax )?invoice(?:$|\s*(?:#|no\b))|(?:straight )?bill of lading$|proof of delivery$|fuel receipt$)/i.test(s));
  return {loadNumber:only(ids),hasRate:all.some(s=>rateTitle.test(s)),hasCdi:all.some(s=>cdiTitle.test(s)),
    invalidDocument:foreign||ids.length!==1||titles.some(s=>!rateTitle.test(s)&&!cdiTitle.test(s))};
}

function section(lines,start,end){
  const i=lines.findIndex(l=>start.test(l.text));
  if(i<0)return [];
  const j=lines.findIndex((l,n)=>n>i&&end.test(l.text));
  return lines.slice(i+1,j<0?lines.length:j);
}

// Read a table column beneath its own heading. Wrapped references and facility
// names stay in that column instead of absorbing the next column's numbers.
function column(lines,label){
  const heading=lines.find(l=>label.test(l.text)),box=heading?.box;
  if(!box)return [];
  const others=lines.filter(l=>l!==heading&&l.box&&Math.abs(l.box.y-box.y)<.008&&l.box.x>box.x);
  const right=Math.min(...others.map(l=>l.box.x),1);
  const values=lines.filter(l=>l.box&&l.box.y>box.y+box.height*.6&&l.box.x>=box.x-.008&&l.box.x<right-.005)
    .sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x).map(l=>l.text);
  return values.some(s=>!s)?[]:values;
}

function address(lines){
  const values=lines.map(l=>l.text).filter(Boolean),found=[];
  for(let i=0;i<values.length-1;i++){
    if(!/^\d+[A-Z]?(?:[-/]\d+)?\s+\S/i.test(values[i])||!cityStateZip.test(values[i+1]))continue;
    const locality=values[i+1].match(cityStateZip);
    found.push({address:values[i]+', '+values[i+1],city:locality[1].replace(/,$/,'')+', '+locality[2],
      place:i>0&&isDocumentParty(values[i-1])&&!/[:@]/.test(values[i-1])?values[i-1]:''});
  }
  return found.length===1?found[0]:{address:'',place:'',city:''};
}

function timing(body){
  const dates=unique(body.map(l=>l.text).filter(s=>date.test(s)));
  const times=column(body,/^Time$/i);
  const clock=clean((times.length?times:body.map(l=>l.text).filter(s=>/^(?:FCFS|Appt\b|Note:)/i.test(s))).join(' '));
  const unresolved=pending.test(clock),day=dates.length===1?dates[0]:'';
  return {date:day,clock,pending:unresolved,
    schedule:[day,unresolved?'Appointment pending - '+clock.replace(/^Appt\s+\d\d:\d\d\s*/i,''):clock].filter(Boolean).join(' · ')};
}

function cdiStops(lines){
  if(lines.filter(l=>/^PICKUPS$/i.test(l.text)).length!==1||lines.filter(l=>/^DROPS$/i.test(l.text)).length!==1)return null;
  const stops=[];
  for(const [heading,kind] of [[/^PICKUPS$/i,'pickup'],[/^DROPS$/i,'delivery']]){
    const block=section(lines,heading,/^(?:PICKUPS|DROPS|Page \d+ of \d+|TQL PO#)/i);
    if(!block.length)continue;
    // The currently supported CDI layout has one Information block per stop.
    // An unfamiliar multi-stop table is left for review, never collapsed.
    if(block.filter(l=>/^Information:$/i.test(l.text)).length!==1)return null;
    const table=block.slice(0,block.findIndex(l=>/^Information:$/i.test(l.text)));
    const info=section(block,/^Information:$/i,/^(?:Commodities:|Page \d+ of \d+)/i);
    const location=address(info),time=timing(table);
    const place=clean(column(table,kind==='pickup'?/^Shed$/i:/^Consignee$/i).join(' '));
    const parts=column(table,kind==='pickup'?/^PU#$/i:/^Delivery PO$/i);
    const reference=parts.length<=2&&parts.every(s=>/^[A-Z\d./_-]+$/i.test(s))&&
      (parts.length<2||/[-/]$/.test(parts[0]))?parts.join(''):'';
    stops.push({kind,...location,...time,place:isDocumentParty(place)?place:location.place,reference});
  }
  return stops;
}

function rateStops(lines){
  return [[/^Pick-up Location$/i,'pickup'],[/^Delivery Location$/i,'delivery']].flatMap(([heading,kind])=>{
    const block=section(lines,heading,/^(?:Commodities:|CARRIER RESPONSIBLE FOR|Delivery Location|TQL Privacy)/i);
    if(!block.length)return [];
    const city=block.find(l=>/^[A-Za-z][A-Za-z .'-]+,\s*[A-Z]{2}$/.test(l.text))?.text||'';
    return [{kind,city,...timing(block)}];
  });
}

function paragraph(pages,start,end){
  for(const page of pages){
    const text=page.lines.map(l=>l.text).filter(s=>s&&!/^(?:Note to|Carrier|•|Page \d+ of \d+)$/.test(s)).join(' ');
    const i=text.search(start);
    if(i<0)continue;
    const tail=text.slice(i),j=tail.search(end);
    return (j>0?tail.slice(0,j):tail).trim().slice(0,2000);
  }
  return '';
}

export function parseTqlRate(pages){
  const identity=tqlPacketIdentity(pages);
  if(!identity)return null;
  if(identity.invalidDocument)return {invalidDocument:true,warnings:['Choose the TQL rate confirmation and driver instructions for one matching TQL PO.']};
  const allReadings=readings(pages),sheets=allReadings.filter((p,i,list)=>
    p.source==='pdf-text-layer'||!list.some(other=>other.number===p.number&&other.source==='pdf-text-layer'));
  const rateSheets=sheets.filter(p=>p.lines.some(l=>rateTitle.test(l.text)));
  const cdiSheets=sheets.filter(p=>p.lines.some(l=>cdiTitle.test(l.text)));
  const warnings=[],one=(values,label)=>{const list=unique(values);if(list.length>1)warnings.push('Different '+label+' values found. Check the original.');return only(list);};
  const out={identifiedRate:true,invalidDocument:false,broker:'TQL',loadNumber:identity.loadNumber,gross:'',extraStops:[],warnings,
    tqlDocuments:{rateConfirmation:identity.hasRate,driverInstructions:identity.hasCdi}};
  if(sheets.some(p=>p.source!=='pdf-text-layer'))warnings.push('Scanned TQL document. Check the suggested fields against the original.');
  const totals=allReadings.filter(p=>p.lines.some(l=>rateTitle.test(l.text))).flatMap(p=>p.lines.map(l=>
    l.text.match(/^(?:Total|Total Carrier Pay)\s*:\s*\$([\d,]+\.\d\d)\s*(USD)?$/i))).filter(Boolean);
  const amounts=unique(totals.map(m=>{try{return parseUSDCents(m[1]);}catch{return null;}}));
  if(amounts.length===1&&amounts[0]>0&&totals.some(m=>m[2])&&
    !rateSheets.some(p=>p.lines.some(l=>/[€£¥]|\b(?:CAD|EUR|GBP|MXN|AUD|CHF)\b|(?:CA|C)\$/i.test(l.text))))
    out.gross=(amounts[0]/100).toFixed(2);
  else warnings.push(identity.hasRate?'Verify the agreed USD carrier total; different or unreadable totals remain blank.':'This TQL driver instruction sheet has no carrier rate. Add the matching rate confirmation PDF.');
  const contacts=sheets.flatMap(p=>section(p.lines,/^TQL CONTACT INFO$/i,/^CARRIER CONTACT$/i));
  out.brokerEmail=one(contacts.map(l=>l.text).filter(s=>/^[\w.+-]+@tql\.com$/i.test(s)&&!/(?:invoice|billing|quickpay|paystatus|claims|noreply)/i.test(s)).map(s=>s.toLowerCase()),'broker email');
  const phones=sheets.flatMap(p=>{const rows=section(p.lines,/^TQL CONTACT INFO$/i,/^CARRIER CONTACT$/i);const matched=column(rows,/^Phone$/i);return matched.length?matched:rows.filter(l=>!l.box).map(l=>l.text);});
  out.brokerPhone=one(phones.filter(s=>/^\d{3}-\d{3}-\d{4}(?:\s*(?:x|ext\.?)\s*\d+)?$/i.test(s)),'broker phone');
  const routes=cdiSheets.map(p=>cdiStops(p.lines));
  const unknownRoute=sheets.some(p=>!cdiSheets.includes(p)&&p.lines.some(l=>/^(?:PICKUPS|DROPS|Information:)$/i.test(l.text)))||routes.some(r=>!r||r.length!==2);
  if(unknownRoute)warnings.push('Review every TQL stop and enter the route in printed order. A continuation or extra stop could not be verified.');
  const summaries=rateSheets.flatMap(p=>rateStops(p.lines));
  for(const kind of ['pickup','delivery']){
    const detailed=unknownRoute?[]:routes.filter(r=>r?.length===2).flatMap(r=>r.filter(s=>s.kind===kind));
    const summary=summaries.filter(s=>s.kind===kind),candidates=detailed.length?detailed:summary;
    const locationConflict=unique([...detailed,...summary].map(s=>s.city.toUpperCase().replace(/[, .'-]+/g,''))).length>1;
    if(locationConflict)warnings.push('Different '+kind+' cities found. Check both TQL documents.');
    out[kind]=locationConflict?'':one(detailed.map(s=>s.address),kind+' address');
    out[kind+'Place']=locationConflict?'':one(detailed.map(s=>s.place),kind+' facility');
    out[kind==='pickup'?'pu':'del']=locationConflict?'':one(detailed.map(s=>s.reference),kind+' reference');
    const days=unique([...detailed,...summary].map(s=>s.date));
    const clocks=unique([...detailed,...summary].map(s=>s.clock.toUpperCase().replace(/\s+/g,'')));
    out[kind+'Window']=unknownRoute||locationConflict||days.length>1||clocks.length>1?'':one(candidates.map(s=>s.schedule),kind+' schedule');
    if(days.length>1)warnings.push('Different '+kind+' dates found. Check both TQL documents.');
    if(clocks.length>1)warnings.push('Different '+kind+' appointment windows found. Check both TQL documents.');
    out[kind+'At']='';out[kind+'Tz']='';
    if([...detailed,...summary].some(s=>s.pending)){
      out[kind+'Instructions']='Appointment is pending. Confirm the '+kind+' time with TQL before travel.';
      warnings.push('The '+kind+' appointment needs to be set. Confirm the time with TQL.');
    }
    if(!out[kind])warnings.push('Add the matching TQL driver instruction (CDI) sheet or enter the full '+kind+' street address.');
  }
  const text=sheets.flatMap(p=>p.lines.map(l=>l.text));
  out.tracking=one(text.filter(s=>/\bTRACKING REQ(?:UIRED|'D)\b/i.test(s)),'tracking');
  out.detention=paragraph(sheets,/TQL must approve all accessorial/i,/TQL Privacy Policy:/i);
  out.podDeadline=paragraph(sheets,/TO ENSURE PROMPT PAYMENT,/i,/(?:FOR )?OTHER OPTIONS, SEE NEXT PAGE\./i);
  const note=paragraph(sheets,/MUST MAKE PICKUP\b/i,/(?:Carrier Requirements:|TQL Privacy Policy:|TQL PO#)/i);
  const requirements=paragraph(sheets,/This shipment is subject to a No Redirect Order\./i,/(?:TQL PO#|TQL Privacy Policy:)/i);
  const weight=only(sheets.flatMap(p=>p.lines.flatMap((l,i)=>l.text==='Estimated Weight'&&/^\d[\d,]*$/.test(p.lines[i+1]?.text||'')?[p.lines[i+1].text]:[])));
  const equipment=only(sheets.map(p=>section(p.lines,/^LOAD INFORMATION$/i,/^Special Temp Instructions$/i)).map(lines=>
    ['Van','Reefer','Flatbed'].find(type=>lines.some(l=>l.text===type))));
  const size=only(text.filter(s=>/^\d{2} ft(?: or \d{2} ft)?$/i.test(s)));
  const commodity=only(sheets.flatMap(p=>{
    const rows=section(p.lines,/^Commodities:$/i,/^(?:DROPS|Delivery Location|CARRIER RESPONSIBLE FOR|TQL Privacy|Page \d+ of \d+)/i);
    return clean(column(rows,/^Commodity$/i).join(' '));
  }));
  out.steps=unique([equipment&&'Equipment: '+[equipment,size].filter(Boolean).join(' · '),weight&&'Estimated weight: '+weight,
    commodity&&'Commodity: '+commodity,note,requirements]).join('\n').slice(0,2000);
  const unload=only(sheets.flatMap(p=>p.lines.flatMap((l,i)=>l.text==='Unloading'?[p.lines[i+1]?.text]:[])));
  if(unload&&!/^Pallet Exchange$/.test(unload))out.lumper='Carrier responsible for unloading: '+unload;
  return out;
}
