// Local Echo layout parser. Reads each new native PDF, never cached load values.
import {checkInInstants} from './detentionReminder.js';
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';

export function parseEchoRate(pages) {
  const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
  const distinct=v=>[...new Set(v.filter(Boolean))];
  const one=v=>{const a=distinct(v);return a.length===1?a[0]:'';};
  const native=pages.flatMap((p,i)=>(p.observations||[]).filter(o=>o.source==='pdf-text-layer').map(o=>({page:p.number??i+1,lines:(o.lines||[]).map(l=>({...l,text:clean(l.text)})).filter(l=>l.text)}))).sort((a,b)=>a.page-b.page);
  const all=native.flatMap(p=>p.lines.map(l=>l.text));
  const header=native.filter(p=>p.lines.some(l=>/^LOAD CONFIRMATION$/i.test(l.text))&&p.lines.some(l=>/^Echo Rep(?:\b|$)/i.test(l.text))&&p.lines.some(l=>/^24\/7 DRIVER SUPPORT\b/i.test(l.text)));
  if(!header.length||!all.some(l=>/\bbetween Echo Global Logistics\b/i.test(l)))return null;
  const bad=message=>({identifiedRate:false,invalidDocument:true,warnings:[message],extraStops:[]});
  if(header.length!==1||all.some(l=>/^(?:(?:FREIGHT |TAX )?INVOICE(?:\s*#|\s+NO\.?\b|$)|(?:STRAIGHT )?BILL OF LADING\b|PROOF OF DELIVERY\b|TQL RATE CONFIRMATION\b|RATE CONFIRMATION$)/i.test(l)))return bad('Select exactly one Echo load confirmation.');
  const h=header[0].lines;
  const identityText=[...all,...pages.flatMap(p=>(p.observations||[]).filter(o=>o.source!=='pdf-text-layer')
    .flatMap(o=>(o.lines||[]).filter(l=>l.confidence>=.95).map(l=>clean(l.text))))];
  const orderIds=distinct(identityText.map(s=>s.match(/^ORDER\s+(\d{5,14})$/i)?.[1]));
  const serviceIds=distinct(identityText.flatMap(s=>[s.match(/^Service for Load\s*#\s*(\d{5,14})\b/i)?.[1],s.match(/ask for Load Number\s+(\d{5,14})\b/i)?.[1]]));
  const allIds=distinct([...orderIds,...serviceIds]);
  if(allIds.length>1||orderIds.length>1)return bad('Different Echo load numbers found. Select a single confirmation.');
  const warnings=[];
  const out={identifiedRate:true,invalidDocument:false,broker:'Echo Global Logistics',loadNumber:orderIds.length===1?orderIds[0]:'',gross:'',extraStops:[],warnings};
  if(!out.loadNumber)warnings.push('Check the printed Echo ORDER number.');
  // Match amounts next to the printed Total cells, only on the payment summary row.
  const rowMatch=(a,b)=>a.box&&b.box&&Math.abs(a.box.y+a.box.height-b.box.y-b.box.height)<.65*Math.max(a.box.height,b.box.height);
  const valueRight=(label,lines,pattern,gap=.25)=>one(lines.filter(l=>rowMatch(label,l)&&l.box.x>=label.box.x+label.box.width-.005&&l.box.x-label.box.x-label.box.width<gap).map(l=>l.text.match(pattern)?.[1]));
  const pay=h.find(l=>/^PAY SUMMARY$/i.test(l.text)&&l.box);
  const totals=[];
  if(pay){
    for(const l of h){
      if(!l.box||l.box.y<pay.box.y-.02||l.box.y>pay.box.y+.12)continue;
      const inline=l.text.match(/^Total\s*:?\s+(\$\s*.+)$/i);
      if(inline)totals.push(inline[1]);
      else if(/^Total\s*:?$/i.test(l.text))totals.push(valueRight(l,h,/^(\$\s*[\d,]+\.\d{2})$/,.22));
    }
  }
  const amounts=totals.map(s=>{try{return parseUSDCents(s.replace(/\s/g,''));}catch{return null;}});
  const usd=distinct(amounts);
  if(totals.length&&amounts.every(n=>n>0)&&usd.length===1&&!all.some(s=>/\b(?:CAD|EUR|GBP|MXN|AUD|CHF)\b|[€£¥]|(?:CA|C)\$/i.test(s)))out.gross=(usd[0]/100).toFixed(2);
  else{out.uncertainTotal=true;warnings.push('Verify the USD total in Echo PAY SUMMARY.');}
  function labelValue(name,pattern){
    return one(h.flatMap(l=>{
      const m=l.text.match(new RegExp('^'+name+'\\s*:?\\s+(.+)$','i'));
      if(m)return [m[1].match(pattern)?.[1]];
      if(l.box&&new RegExp('^'+name+'\\s*:?$','i').test(l.text))return [valueRight(l,h,pattern)];
      return [];
    }));
  }
  out.brokerEmail=labelValue('Rep Email',/^([\w.+-]+@echo\.com)$/i).toLowerCase();
  out.brokerPhone=labelValue('Rep Phone',/^(\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})$/i);
  if(!out.brokerEmail)warnings.push('Confirm the booking or Echo rep email.');
  const distance=labelValue('Distance',/^([\d,.]+\s+Miles)$/i);
  const trailer=one(h.map(l=>l.text.match(/^TRAILER TYPE:\s*(.+)$/i)?.[1]));
  const tracking=one(all.filter(l=>/^Electronic Tracking Must Be Provided Throughout Transit$/i.test(l)));
  const delays=one(all.filter(l=>/^Report All Issues, Delays and Additional Charges Immediately to 24\/7 Driver Support$/i.test(l)));
  const support=one(h.filter(l=>/^24\/7 DRIVER SUPPORT\b/i.test(l.text)).map(l=>l.text));
  const note=h.find(l=>/^Note:\s*Delivery Note:/i.test(l.text)&&l.box);
  let equipmentNote='';
  if(note){
    const next=h.filter(l=>l.box&&l.box.y>note.box.y&&l.box.y-note.box.y<.025&&Math.abs(l.box.x-note.box.x)<.025&&/^(?:DOT number|and |requires )/i.test(l.text)).sort((a,b)=>a.box.y-b.box.y);
    equipmentNote=[note.text.replace(/^Note:\s*/i,''),...next.map(l=>l.text)].join(' ');
  }
  // These are document requirements, not a promised accessorial payment or a
  // POD deadline. Preserve the printed clauses without inventing those terms.
  const billing=all.filter(s=>/SIGNED BOL\s*\/\s*SIGNED DELIVERY RECEIPT\s*\/\s*SIGNED RATE CONFIRMATION SHEET|LOAD\s*\/\s*UNLOAD\s*\/\s*LUMPER RECEIPTS MUST ACCOMPANY INVOICING|ALL ACCESSORIAL CHARGES MUST BE PRE-APPROVED|MUST REFERENCE LOAD # ON ALL CORRESPONDENCES/i.test(s));
  const seal=one(native.map(p=>{
    const start=p.lines.find(l=>/^Trailer seals must be applied, with the seal number noted on the bill of lading/i.test(l.text));
    if(!start?.box)return '';
    const continuation=p.lines.filter(l=>l.box&&Math.abs(l.box.x-start.box.x)<.015&&l.box.y>=start.box.y&&l.box.y-start.box.y<.055)
      .sort((a,b)=>a.box.y-b.box.y);
    const stop=continuation.findIndex((l,i)=>i&&/^To the extent|^Carrier |^Only the Carrier/i.test(l.text));
    return (stop<0?continuation:continuation.slice(0,stop)).map(l=>l.text).join(' ');
  }));
  out.tracking=tracking;out.detention='';out.layover='';out.lumper='';out.podDeadline='';
  out.steps=distinct([trailer&&'Equipment: '+trailer,distance&&'Distance: '+distance,support,tracking,delays,equipmentNote,seal,...billing]).join('\n');
  const cityLine=/^([A-Z][A-Z .'-]+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i;
  const printedDate=/^(\d{1,2})\/(\d{1,2})\/(20\d{2})\s+([01]\d|2[0-3]):([0-5]\d)$/;
  const zoneFor=(state,zip)=>{
    if(['NY','NJ','CT','MA','RI','VT','NH','ME','PA','DE','MD','VA','WV','NC','SC','GA','OH','DC'].includes(state))return 'America/New_York';
    if(['IL','WI','MN','IA','MO','AR','LA','MS','AL','OK'].includes(state))return 'America/Chicago';
    if(['CA','WA'].includes(state))return 'America/Los_Angeles';
    if(['CO','UT','WY','NM'].includes(state))return 'America/Denver';
    if(state==='IN'&&/^(?:460|461|462)/.test(zip))return 'America/Indiana/Indianapolis';
    return '';
  };
  function instant(printed,zone){
    const m=printed.match(printedDate);
    if(!m||!zone)return '';
    const [,mon,day,yr,hr,min]=m;
    const wall=yr+'-'+mon.padStart(2,'0')+'-'+day.padStart(2,'0')+'T'+hr+':'+min;
    const candidates=checkInInstants(wall,zone);
    return candidates.length===1?candidates[0].replace('.000Z','Z'):'';
  }
  const stops=[];
  for(const p of native){
    const rows=p.lines.filter(l=>l.box).sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
    const heads=rows.filter(l=>/^(?:Pickup|Drop)$/i.test(l.text)&&l.box.x>.32&&l.box.x<.62);
    for(const heading of heads){
      const kind=/^pickup$/i.test(heading.text)?'pickup':'delivery';
      const after=rows.filter(l=>l.box.y>heading.box.y+.008);
      const end=after.find(l=>/^(?:Pickup|Drop)(?: INSTRUCTIONS)?$|^INVOICE PAYMENT REQUIREMENTS:?$/i.test(l.text));
      const block=after.filter(l=>!end||l.box.y<end.box.y-.003);
      const left=block.filter(l=>l.box.x<.44).map(l=>l.text);
      const right=block.filter(l=>l.box.x>.44).map(l=>l.text);
      const cities=left.map((s,i)=>({m:s.match(cityLine),i})).filter(c=>c.m);
      const city=cities.length===1?cities[0]:null;
      let address='',place='',zone='';
      const streetIndex=left.findIndex(s=>/^\d+[A-Z-]*\s+\S/.test(s));
      if(city&&streetIndex>=1&&streetIndex<=2&&city.i>streetIndex&&city.i<=streetIndex+2&&
          left.slice(0,streetIndex).every(s=>!/^\d|[:@$]/.test(s))&&
          left.slice(streetIndex+1,city.i).every(s=>/^(?:Suite|Ste\.?|Unit|Building|Bldg\.?|Floor|Fl\.?|c\/o)\b/i.test(s))){
        const [,name,st,zip]=city.m;
        const street=left.slice(streetIndex,city.i).join(', ').replace(/,\s*c\/o\s+.+$/i,'');
        address=street+', '+name+', '+st.toUpperCase()+' '+zip;place=left.slice(0,streetIndex).join(' ');zone=zoneFor(st.toUpperCase(),zip);
      }
      const refPattern=kind==='pickup'?/^PKU\s*#\s*(.+)$/i:/^DELV\s*#\s*(.+)$/i;
      const reference=one(right.map(s=>s.match(refPattern)?.[1]));
      const earliest=one(right.map(s=>s.match(/^Earliest:\s*(.+)$/i)?.[1]).filter(s=>s&&printedDate.test(s)));
      const latest=one(right.map(s=>s.match(/^Latest:\s*(.+)$/i)?.[1]).filter(s=>s&&printedDate.test(s)));
      const schedule=distinct([earliest,latest]).join(' – ');
      const start=earliest&&zone?instant(earliest,zone):'',finish=latest&&zone?instant(latest,zone):'';
      const validWindow=!!(start&&finish&&start<=finish);
      // Earliest/latest describe an arrival window. Only an equal pair is a
      // booked appointment; keep both printed endpoints for a wider window.
      const at=validWindow&&start===finish?start:'';
      if(!address||!reference||!schedule)warnings.push('Review Echo '+kind+' facility, reference and printed window.');
      if(schedule&&!validWindow)warnings.push('Verify local '+kind+' time and zone.');
      const instructionRows=end&&/INSTRUCTIONS$/i.test(end.text)?after.filter(l=>l.box.y>end.box.y+.008):[];
      const instructionEnd=instructionRows.findIndex(l=>/^(?:Pickup|Drop)$|^INVOICE PAYMENT REQUIREMENTS:?$/i.test(l.text));
      const instructions=instructionEnd<0?instructionRows:instructionRows.slice(0,instructionEnd);
      const details=[...right.filter(s=>/^(?:Weight|Pallets):\s*[\d,.]+(?:\s+\w+)?$/i.test(s)),...left.filter(s=>/^(?:Case:\s*[\d,.]+|Item:\s*\S.*)$/i.test(s)),
        ...instructions.map(l=>l.text),kind==='delivery'&&equipmentNote].filter(Boolean).join('\n');
      stops.push({kind,place,address,reference,schedule,at,zone,detail:details});
    }
  }
  if(stops.length<2||stops[0].kind!=='pickup'||stops.at(-1).kind!=='delivery'||stops.some(s=>!s.address)){
    warnings.push('Review all Echo stops and their order in the original.');
    return out;
  }
  out.extraStops=stops.slice(1,-1);
  for(const s of [stops[0],stops.at(-1)]){
    const k=s.kind;
    out[k]=s.address;out[k+'Place']=s.place;out[k+'Window']=s.schedule;
    out[k+'At']=s.at;out[k+'Tz']=s.zone;out[k+'Instructions']=s.detail;
    out[k==='pickup'?'pu':'del']=s.reference;
  }
  return out;
}

// The observed Echo template has two header logos and one billing logo. Match
// their exact geometry and surrounding native anchors. Any additional image,
// moved graphic, uninspected page or damaged native text still requires OCR.
export function echoLogoOnly(lines,coverage){
  if(coverage?.rasterInspection!=='inspected'||!Array.isArray(coverage.rasterRegions))return false;
  const clean=lines.map(l=>({...l,text:String(l.text||'').trim()}));
  const has=re=>clean.some(l=>re.test(l.text));
  const repeated=clean.filter(l=>/([\p{L}\p{N}])\1{7,}/u.test(l.text));
  const weakPlaceholders=coverage.nativeQuality==='weak'&&coverage.reasons?.includes('repeated-native-glyphs')&&
    coverage.reasons.every(r=>r==='repeated-native-glyphs'||r==='possible-raster-fields')&&
    repeated.length>0&&repeated.every(l=>/^0{10}$/.test(l.text)&&l.box?.x<.44);
  if(coverage.nativeQuality!=='usable'&&!weakPlaceholders)return false;
  const matches=(actual,expected)=>['x','y','width','height'].every(k=>Math.abs(actual[k]-expected[k])<.003);
  const regions=coverage.rasterRegions;
  if(coverage.imageCount===2&&regions.length===2&&has(/^LOAD CONFIRMATION$/i)&&has(/^ORDER\s+\d{5,14}$/i)&&
     has(/^24\/7 DRIVER SUPPORT\b/i)&&has(/^Rep Email$/i)&&has(/^[\w.+-]+@echo\.com$/i)&&has(/^PAY SUMMARY$/i)&&has(/between Echo Global Logistics/i)){
    const expected=[{x:.686495,y:.045455,width:.239975,height:.114633},{x:.036765,y:.062932,width:.260912,height:.075096}];
    return expected.every(e=>regions.some(r=>matches(r,e)));
  }
  return coverage.imageCount===1&&regions.length===1&&has(/^Pickup$/i)&&has(/^Drop$/i)&&
    has(/^INVOICE PAYMENT REQUIREMENTS:?$/i)&&has(/^SUBMIT INVOICE TO:$/i)&&has(/^APTRUCKLOAD@ECHO\.COM$/i)&&has(/^SIGNATURE:/i)&&
    matches(regions[0],{x:.372159,y:.827230,width:.238750,height:.037388});
}
