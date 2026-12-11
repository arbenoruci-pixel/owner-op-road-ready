// Lange's printed native PDF layout. Never cache values from earlier loads.
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';

const clean=value=>String(value??'').replace(/\s+/g,' ').trim();
const unique=values=>[...new Set(values.filter(value=>value!==''&&value!=null))];
const only=values=>{const list=unique(values);return list.length===1?list[0]:'';};
const heading=/^Carrier Rate Confirmation and Dispatch$/i;
const broker=/^Lange Logistics(?:,?\s+Inc\.?)?(?:\s+Chicago)?$/i;
const stop=/^(Shipper Pickup|Consignee Delivery)(?:\s+\(Stop \d+\))?(?:\s*[-–]\s*(.*))?$/i;
const loadId=/^Load Number:\s*([A-Z0-9-]{4,20})$/i;
const usd=/^(?:USD\s+)?\$?\s*([\d,]+\.\d{2})$/i;
const time='(?:[01]\\d|2[0-3]):[0-5]\\d';
const windowPattern=new RegExp('^Shipping/Receiving Hours:\\s*('+time+')\\s*[-–]\\s*('+time+')$','i');

export function parseLangeRate(pages){
  const native=pages.map(p=>(p.observations||[]).filter(o=>o.source==='pdf-text-layer').flatMap(o=>o.lines||[])
    .map(l=>({...l,text:clean(l.text)})).filter(l=>l.text));
  const headers=native.map((lines,i)=>({lines,i})).filter(p=>p.lines.some(l=>heading.test(l.text))&&p.lines.some(l=>broker.test(l.text)));
  if(!headers.length)return null;
  const bad=message=>({identifiedRate:false,invalidDocument:true,extraStops:[],warnings:[message]});
  if(headers.length!==1||headers[0].i!==0||native.some(lines=>!lines.length)||
    native.flat().filter(l=>heading.test(l.text)).length!==1||
    native.flat().some(l=>/^(?:[A-Z]+ )?RATE CONFIRMATION$|^(?:FREIGHT |TAX )?INVOICE(?:$|\s+#)|^(?:STRAIGHT )?BILL OF LADING$|^PROOF OF DELIVERY$/i.test(l.text)))
    return bad('Select the complete Lange rate confirmation for a single load.');
  const first=headers[0].lines;
  const all=native.flat().map(l=>l.text);
  const match=(lines,re)=>only(lines.map(s=>s.match(re)?.[1]));
  const ids=unique(all.map(s=>s.match(loadId)?.[1]));
  const headerId=match(first.map(l=>l.text),loadId);
  if(ids.length>1)return bad('Different Lange load numbers found. Select a single confirmation.');
  const warnings=[];
  const result={identifiedRate:true,invalidDocument:false,broker:'Lange Logistics',loadNumber:headerId,gross:'',extraStops:[],warnings};
  if(!headerId)warnings.push('Verify the printed Lange load number.');
  const rows=first.filter(l=>l.box).sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
  const labels=rows.filter(l=>/^Total Cost$/i.test(l.text));
  const rightAmounts=labels.flatMap(l=>rows.filter(r=>r.box.x>l.box.x+.2&&Math.abs(r.box.y-l.box.y)<.008));
  const rightTotal=rightAmounts.map(r=>r.text.match(usd)?.[1]);
  const headerAmount=first.map(l=>l.text.match(/^Rate:\s*USD\s+([\d,]+\.\d{2})\s+Fixed Cost$/i)?.[1]).filter(Boolean);
  const totals=[...headerAmount,...rightTotal.filter(Boolean)].map(s=>{
    try{return parseUSDCents(s);}catch{return null;}
  });
  if(totals.length&&(!labels.length||rightTotal.length&&rightTotal.every(Boolean))&&totals.every(n=>n>0)&&unique(totals).length===1&&
    !all.some(s=>/^(?:Rate:|Total Cost).*(?:\bCAD\b|\bEUR\b|€|£)/i.test(s)))result.gross=(totals[0]/100).toFixed(2);
  else warnings.push('Verify the Lange USD total against Total Cost.');
  const company=rows.find(l=>broker.test(l.text));
  const rateRow=rows.find(l=>loadId.test(l.text));
  const brokerBlock=company?rows.filter(l=>l.box.x>=company.box.x-.04&&l.box.y>company.box.y&&l.box.y<(rateRow?.box.y??company.box.y+.12)).map(l=>l.text):[];
  result.brokerEmail=match(brokerBlock,/^([\w.+-]+@langelogistics\.com)$/i).toLowerCase();
  result.brokerPhone=match(brokerBlock,/^(\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?:\s+\(phone\))?$/i);
  const equipment=match(first.map(l=>l.text),/^Equipment Type:\s*(.+)$/i);
  const temperature=match(first.map(l=>l.text),/^Temp Control:\s*(.+)$/i);
  const fees=all.filter(s=>/^\$[\d,.]+ fee for not accepting tracking|^FCFS shippers do not pay detention\.$|^Broker must be informed if temperature differs|^Case count on shipper BOL/i.test(s));
  result.detention=only(all.filter(s=>/^Detention will be paid at \$[\d,.]+ p\/hour starting \d+ hours? after appt time\.$/i.test(s)));
  result.steps=unique([equipment&&'Equipment: '+equipment,temperature&&'Temp Control: '+temperature,...fees]).join('\n');
  result.tracking=only(fees.filter(s=>/tracking/i.test(s)));
  result.reeferInstructions=unique([temperature,...fees.filter(s=>/temperature/i.test(s))]).join('\n');
  const stops=[];
  const heads=native.flatMap((lines,page)=>lines.filter(l=>l.box&&stop.test(l.text)).map(l=>({page,l})));
  for(const [i,{page,l}] of heads.entries()){
    const [,marker,titleRef]=l.text.match(stop);
    const kind=/Pickup/i.test(marker)?'pickup':'delivery';
    const next=heads[i+1];
    const end=native[page].find(r=>r.box?.y>l.box.y&&/^Carrier Fees$/i.test(r.text));
    const limit=next?.page===page?next.l.box.y:end?.box.y??1;
    const block=native[page].filter(r=>r.box&&r.box.y>l.box.y+.005&&r.box.y<limit).sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
    const left=block.filter(r=>r.box.x<l.box.x+.2).map(r=>r.text);
    const right=block.filter(r=>r.box.x>=l.box.x+.2).map(r=>r.text);
    const cityPattern=/^([A-Z][A-Z .'-]+),\s*([A-Z]{2})(?:\s+(?:US|USA))?\s+(\d{5}(?:-\d{4})?)$/i;
    const cityIndex=left.findIndex(s=>cityPattern.test(s));
    const streetIndex=left.findIndex(s=>/^\d+[A-Z-]*\s+\S/i.test(s));
    let address='',place='',zone='';
    if(streetIndex===1&&cityIndex===2&&left.filter(s=>cityPattern.test(s)).length===1){
      const [,city,state,zip]=left[cityIndex].match(cityPattern);
      address=left[streetIndex]+', '+city+', '+state.toUpperCase()+' '+zip;
      place=left[0];
      if(/^(?:NJ|NY|PA|CT|MA|RI|VT|NH|ME|DE|MD|VA|WV|NC|SC|GA|OH|DC)$/i.test(state)||
        (state.toUpperCase()==='FL'&&/^3[3-4]\d/.test(zip)))zone='America/New_York';
      if(/^(?:IL|WI|MN|IA|MO|AR|LA|MS|AL|OK)$/i.test(state))zone='America/Chicago';
      if(/^(?:CA|WA)$/i.test(state))zone='America/Los_Angeles';
    }
    const stopRef=match(right,/^Pickup\/Delivery Number:\s*(.+)$/i);
    const reference=stopRef&&titleRef&&stopRef.toLowerCase()!==titleRef.toLowerCase()?'':stopRef||titleRef||'';
    const printedDate=match(left,/^Expected Date:\s*(\d{1,2}\/\d{1,2}\/20\d{2})$/i);
    const hours=only(left.filter(s=>windowPattern.test(s)));
    const schedule=[printedDate,hours?.replace(windowPattern,'$1–$2')].filter(Boolean).join(' ');
    const details=right.filter(s=>/^\d[\d,]*\s+lbs\b|^.+\s+-\s+\d+\s+pallets\b/i.test(s));
    for(const line of block.filter(r=>r.box.x>=l.box.x+.2&&/^(?:Pickup|Delivery) Instructions:\s*\S/i.test(r.text))){
      const next=block.find(r=>r.box.y>line.box.y&&r.box.y-line.box.y<.018&&Math.abs(r.box.x-line.box.x)<.015&&
        !/^[\w /-]+:/.test(r.text)&&!/[#@]/.test(r.text));
      details.unshift([line.text,next?.text].filter(Boolean).join(' '));
    }
    if(!address||!reference||!printedDate||!hours)warnings.push('Review Lange '+kind+' address, reference and printed hours.');
    stops.push({kind,place,address,reference,schedule,at:'',zone,detail:details.join('\n')});
  }
  if(stops.length<2||stops[0].kind!=='pickup'||stops.at(-1).kind!=='delivery'||stops.some(s=>!s.address)){
    warnings.push('Verify all Lange stops and their order in the original PDF.');
    return result;
  }
  result.extraStops=stops.slice(1,-1);
  for(const s of [stops[0],stops.at(-1)]){
    const k=s.kind;
    result[k]=s.address;result[k+'Place']=s.place;result[k+'Window']=s.schedule;
    result[k+'At']='';result[k+'Tz']=s.zone;result[k+'Instructions']=s.detail;
    const deferred=/^(?:on|see) (?:the )?bol$/i.test(s.reference);
    result[k==='pickup'?'pu':'del']=deferred?'':s.reference;
    if(deferred)result[k+'Instructions']=[s.detail,'Reference: '+s.reference].filter(Boolean).join('\n');
  }
  return result;
}
