// Scotlynn's confirmation is a separate sheet, often after the terms page.
// Keep proposals local to that sheet, including each stop's two-column window.
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';
import {invoiceReading} from './companyInvoiceReader.js';

const clean=value=>String(value||'').replace(/\s+/g,' ').trim();
const unique=values=>[...new Set(values.filter(Boolean))];
function only(values){
  const list=unique(values);
  return list.length===1?list[0]:'';
}
const company=/\bScotlynn USA Division\b/i;
const order=/^(?:Order|Load)\s*(?:#|No\.?|Number|:)\s*[:#]?\s*(\d{5,12})\b/i;
const stopHeading=/^(PU|SO|S0|DEL)\s*(\d{1,2})\s+Name\s*:/i;
const dateTime=/(\d{1,2}\/\d{1,2}\/\d{4}\s+(?:(?:[01]?\d|2[0-3]):?[0-5]\d|(?:0?[1-9]|1[0-2])(?=\s*[ap]\.?m))(?:\s*[ap]\.?m\.?)?(?:\s+(?:[ECMP][DS]?T|UTC))?)(?![a-z0-9])/i;
const locality=/^([A-Z][A-Z .'-]+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i;

// OCR can return the dollar amount first if the digits sit slightly higher
// than the label. Pair only cells on the same baseline, in reading order.
function payRows(lines){
  const rows=[];
  for(const cell of lines){
    const row=rows.at(-1),a=row?.[0].box,b=cell.box;
    if(a&&b&&Math.abs(a.y+a.height-b.y-b.height)<.6*Math.min(a.height,b.height))row.push(cell);
    else rows.push([cell]);
  }
  return rows.map(row=>({
    text:row.sort((a,b)=>a.box.x-b.box.x).map(l=>l.text).join(' '),
    confidence:100*Math.min(...row.map(l=>l.confidence)),
  }));
}

function operations(lines){
  const index=lines.findIndex(l=>/^Operations Contact\b/i.test(l.text));
  if(index<0)return {};
  const heading=lines[index],contacts=[];
  for(const line of lines.slice(index+1,index+22)){
    if(/^(?:Carrier:|Stop Details)/i.test(line.text))break;
    if(heading.box&&line.box){
      if(Math.abs(heading.box.x-line.box.x)>.09)continue;
    }else if(/^Billing Contact\b/i.test(line.text))break;
    if(line.confidence>=.8||(/^ph(?:one)?\s*:/i.test(line.text)&&line.confidence>=.72))contacts.push(line.text);
  }
  const emails=contacts.map(s=>s.match(/^(?:email:\s*)?([\w.+-]+@scotlynn\.com)$/i)?.[1]?.toLowerCase())
    .filter(s=>s&&!/(?:account|billing|pay|invoice|claims|quickpay|noreply)/i.test(s));
  const phones=contacts.map(s=>s.match(/^ph(?:one)?\s*:\s*(\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?:\s*x\s*\d*)?$/i)?.[1]);
  return {brokerEmail:only(emails),brokerPhone:only(phones)};
}

// Use only labelled fields on this order sheet. Never copy temperatures
// from the broker's generic terms or infer a setpoint from the equipment.
function reeferFields(lines,warnings){
  const header=lines.slice(0,lines.findIndex(l=>/^Stop Details\b/i.test(l.text)));
  const text=header.map(l=>l.text).join(' ');
  const temperature=/\b(?:Temp(?:erature)?|Set[ -]?point)\s*:\s*([+−-]?\s*\d+(?:\.\d+)?\s*(?:°\s*)?[FC]?(?:\s*(?:to|[-–])\s*[+−-]?\s*\d+(?:\.\d+)?\s*(?:°\s*)?[FC]?)?)(?![a-z\d.])/gi;
  const mode=/\bReefer Mode\s*:\s*(Continuous(?: Run)?|Cycle(?: Sentry)?|Start\s*\/\s*Stop|Stop\s*\/\s*Start)\b/gi;
  const temps=unique([...text.matchAll(temperature)].map(m=>m[1].trim()));
  const modes=unique([...text.matchAll(mode)].map(m=>m[1].trim()));
  const reefer=/\bTrailer\s*:\s*(?:reefer|refrigerated)\b/i.test(text)||temps.length||modes.length;
  if(!reefer)return '';
  if(temps.length!==1||!/[FC]$/i.test(temps[0])||modes.length!==1||
     header.some(l=>l.confidence<.8&&/(?:temp|reefer|\d+\s*°?\s*[fc]\b|continuous|cycle)/i.test(l.text))){
    warnings.push('Verify the reefer temperature, sign, units and mode against the original before assigning.');
  }
  return [temps.length===1&&'Temp: '+temps[0],modes.length===1&&'Reefer Mode: '+modes[0]].filter(Boolean).join(' · ');
}

function routeStops(lines){
  const rows=lines.map(l=>l.confidence>=.65||/^Stop Details$/i.test(l.text)||
    (l.confidence>=.55&&locality.test(l.text))?l.text:'');
  const blocks=[];
  for(const text of rows){
    if(/^Stop Details\b/i.test(text))blocks.push([]);
    else if(blocks.length)blocks.at(-1).push(text);
  }
  return blocks.map(block=>{
    const text=clean(block.join(' '));
    const heading=text.match(stopHeading);
    if(!heading)return null;
    const kind=heading[1].toUpperCase()==='PU'?'pickup':'delivery';
    const place=text.slice(heading[0].length).trim().split(/\s+(?:Arrive Between|Address)\s*:/i)[0];
    const cells=block.map(s=>s.replace(/(?:^|\s+)(?:Arrive Between|And|Contact|Phone|Pallets|Cases|Weight)\s*:.*$/i,'').trim()).filter(Boolean);
    const i=cells.findIndex(s=>/^Address\s*:/i.test(s));
    const street=i<0?'':cells[i].replace(/^Address\s*:\s*/i,'')||cells[i+1];
    const city=i<0?null:cells.slice(i+1,i+3).map(s=>s.match(locality)).find(Boolean);
    const address=city&&/^\d+[A-Z-]*\s+\S/i.test(street)?street+', '+city[1]+', '+city[2]+' '+city[3]:'';
    const when=label=>text.match(new RegExp(label+'\\s*:\\s*'+dateTime.source,'i'))?.[1];
    const schedule=unique([when('Arrive Between'),when('\\bAnd')]).join(' – ');
    const refs=block.map(line=>line.match(/^Ref\s*:\s*(PU|SO|DEL)\s+([A-Z\d./_-]+)\b/i))
      .filter(match=>match&&(/^PU$/i.test(match[1])===(kind==='pickup')));
    const detail=block.filter(s=>/^(?:Cases|Weight):\s*\d[\d,.]*(?:\s*(?:lb[s]?|kg))?$/i.test(s)).join('\n');
    return {index:Number(heading[2]),kind,place:isDocumentParty(place)?place:'',address,schedule,reference:only(refs.map(m=>m[2])),detail};
  });
}

function terms(readings){
  const page=readings.find(p=>p.lines.some(l=>/^Rate Confirmation Agreement for Scotlynn USA Division\b/i.test(l.text)));
  const rows=(page?.lines||[]).map(l=>l.confidence>=.8?l.text.replace(/^[^\s]\s+/,'').replace(/^Alltrailers\b/i,'All trailers'):'');
  function clause(prefix){
    const i=rows.findIndex(s=>prefix.test(s));
    if(i<0)return '';
    let text=rows[i];
    if(!/[.!?]$/.test(text)&&/^[a-z]/.test(rows[i+1]||''))text+=' '+rows[i+1];
    return /[.!?]$/.test(text)?text:'';
  }
  return {
    tracking:clause(/^Check Calls must\b/i),
    detention:clause(/^Loading\/Unloading delays\b/i),
    steps:[clause(/^Case and pallet count\b/i),clause(/^All trailers must be sealed\b/i),
      clause(/^All additional expenses\b/i)].filter(Boolean).join('\n'),
  };
}

export function parseScotlynnRate(pages){
  const readings=pages.flatMap((page,i)=>page.observations.map(o=>({
    number:page.number??i+1,source:o.source==='pdf-text-layer'?'pdf':'ocr',
    lines:o.lines.map(l=>({...l,text:clean(l.text),confidence:o.source==='pdf-text-layer'?1:l.confidence??0})).filter(l=>l.text),
  })));
  const sheets=readings.filter(p=>p.lines.some(l=>company.test(l.text))&&
    p.lines.some(l=>/^Rate Confirmation\b(?! Agreement)/i.test(l.text))&&p.lines.some(l=>/^Stop Details\b/i.test(l.text)));
  if(!sheets.length)return null;
  const ids=unique(readings.flatMap(p=>p.lines.map(l=>l.text.match(order)?.[1])));
  if(ids.length>1||unique(sheets.map(p=>p.number)).length>1)
    return {invalidDocument:true,warnings:['Select one Scotlynn order and check its load number.']};
  const sheet=sheets.find(p=>p.source==='pdf')||sheets[0],{lines}=sheet;
  const warnings=[];
  if(sheet.source==='ocr')warnings.push('Scanned confirmation. Check the order number, contacts, times and rate against the PDF.');
  const loadNumber=only(lines.map(l=>l.confidence>=.8&&l.text.match(order)?.[1]));
  const out={identifiedRate:true,broker:'Scotlynn USA Division',loadNumber,...operations(lines),...terms(readings),gross:'',
    reeferInstructions:reeferFields(lines,warnings),extraStops:[],warnings};
  if(!loadNumber)warnings.push('Check the printed order number.');
  if(!out.brokerEmail)warnings.push('Confirm the operations email before assigning.');
  const bill=invoiceReading(readings.map(p=>({...p,lines:payRows(p.lines)})),'ratecon',{loadNumber});
  if(bill.cents>0&&bill.page===sheet.number&&/^Total Carrier Pay$/i.test(bill.label))
    out.gross=Math.floor(bill.cents/100)+'.'+String(bill.cents%100).padStart(2,'0');
  else warnings.push('Verify the total carrier pay in USD on the signed sheet.');
  const stops=routeStops(lines);
  if(stops.length<2||stops[0]?.kind!=='pickup'||stops.at(-1)?.kind!=='delivery'||stops.some((s,i)=>s?.index!==i+1)){
    warnings.push('Check every stop and enter the route in printed order.');
    return out;
  }
  out.extraStops=stops.slice(1,-1).map(({index,...s})=>s);
  const commodity=only(lines.map(l=>l.confidence>=.8&&l.text.match(/^Commodity:\s*(.+?)(?:\s+Trailer:.*)?$/i)?.[1]));
  for(const stop of [stops[0],stops.at(-1)]){
    const {kind}=stop;
    out[kind]=stop.address;
    out[kind+'Place']=stop.place;
    out[kind+'Window']=stop.schedule;
    out[kind+'Instructions']=[kind==='pickup'&&commodity&&'Commodity: '+commodity,stop.detail].filter(Boolean).join('\n');
    out[kind==='pickup'?'pu':'del']=stop.reference;
  }
  if(stops.some(s=>!s.address||!s.place)||lines.some(l=>l.confidence<.8&&locality.test(l.text)))
    warnings.push('Check each facility, city and ZIP against the original PDF.');
  warnings.push('Confirm the appointment windows and local time zones before assigning.');
  return out;
}
