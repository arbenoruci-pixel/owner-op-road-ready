// Company Control's numbered, two-column carrier confirmation. All values are
// review suggestions. Keep the original page text intact for the PDF comparison.
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';

export const combinedTitle=/^(?:carrier )?(?:rate (?:and|&) load|load (?:and|&) rate) confirmation$/i;
const stopTitle=/^(Shipper Pickup|Consignee Delivery) \(Stop\s*#?\s*(\d+)\)$/i;
const loadLabel=/^load number\s*:\s*[\w./-]*\d[\w./-]*$/i;
const agreement=/^rate confirmation agreement for (.+)$/i;
const values=(rows,re)=>rows.map(row=>row.match(re)?.[1]).filter(Boolean);
const trusted=(page,line)=>page.source==='pdf'||line.confidence>=.88?line.text.trim():'';

// This layout puts the broker's logo opposite the printed company header.
// Do not OCR the entire route a second time for this one header graphic.
// Images near the load details, fees or stops still go through the scan path.
export function headerGraphicOnly(lines,coverage){
  if(coverage.nativeQuality!=='usable'||coverage.rasterInspection!=='inspected'||
    coverage.rasterRegions.length!==1||!combinedTitle.test(lines[0]?.text)||!lines.some(l=>stopTitle.test(l.text)))return false;
  const title=lines[0].box,company=lines[1]?.box,load=lines.find(l=>loadLabel.test(l.text))?.box;
  const [box]=coverage.rasterRegions;
  return !!(title&&company&&load&&company.x>=.45&&box.x+box.width<company.x&&
    box.y>=title.y+title.height&&box.y+box.height<load.y&&box.width*box.height<.035);
}

// "Total Cost" is only carrier pay within this page's freight fee table.
// Leave amounts, confidence and page boundaries to the usual USD checks.
export function carrierFeeRows(rows,source){
  let section='';
  return rows.map(row=>{
    const text=row.text.trim();
    if(source==='ocr'&&!(row.confidence>=88))section='';
    else if(/^carrier fees$/i.test(text))section='fees';
    else if(section==='fees'&&/^(?:description(?: cost)?|cost)$/i.test(text))return row;
    else if(section==='fees'&&/^net freight charges\b/i.test(text))section='freight';
    else if(section==='freight'&&/^(?:USD|\$)\s*[\d,.]+$/i.test(text))return row;
    else if(section==='freight'&&/^total cost\b/i.test(text)){
      section='';
      return {...row,text:text.replace(/^total cost\b/i,'Total Carrier Pay')};
    }else section='';
    return row;
  });
}

export function carrierHeader(pages,one){
  const rows=pages.map(p=>p.lines.map(l=>trusted(p,l)));
  const header=rows.find(r=>r.slice(0,5).some(s=>combinedTitle.test(s))&&r.some(s=>loadLabel.test(s)));
  if(!header)return {};
  const start=header.findIndex(s=>combinedTitle.test(s))+1,end=header.findIndex(s=>loadLabel.test(s));
  if(end<=start||end-start>12)return {};
  const block=header.slice(start,end);
  const name=block[0].replace(/\s*\(Global Default\)$/i,'');
  const parties=values(rows.flat(),agreement);
  // LIWMI prints its agreement inline instead of a standalone party line.
  if(/^liwmi logistics$/i.test(name)&&block.some(s=>/^[\w.+-]+@liwmilogistics\.com$/i.test(s))&&
     /rate confirmation agreement between liwmi logistics\b/i.test(rows.flat().join(' ')))parties.push(name);
  if(!isDocumentParty(name)||/^[\d(]|[:@]|^(?:carrier|shipper|consignee|contact)\b/i.test(name)||
    !parties.length||parties.some(p=>p.toLowerCase()!==name.toLowerCase()))return {};
  const emails=values(block,/^([\w.+-]+@[\w.-]+\.[a-z]{2,})$/i);
  return {name,phone:one(values(block,/^([\d+(). -]{7,30})\s+\(phone\)$/i),'broker phone'),
    email:emails.some(e=>/^(?:pod|billing|payments?|invoices?|accounts?|accounting|ap|claims|docs?|noreply)\b/i.test(e))?'':one(emails,'broker email')};
}

// A second scan must not duplicate numbered stops already present in the
// text layer. Monetary and document identity checks still use both readings.
export function layoutPages(readings){
  const native=new Set(readings.filter(p=>p.source==='pdf'&&p.lines.some(l=>stopTitle.test(l.text))).map(p=>p.number));
  return readings.filter(p=>p.source==='pdf'||!native.has(p.number));
}

export function numberedRoute(pages,addressBlock,one){
  const stops=[];
  for(const page of pages){
    const rows=page.lines.map(l=>trusted(page,l));
    for(const [i,line] of rows.entries()){
      const title=stopTitle.exec(line);
      if(!title)continue;
      const kind=/^shipper/i.test(title[1])?'pickup':'delivery';
      const block=[],left=[];
      const x=page.lines[i].box?.x;
      for(let j=i+1;j<rows.length&&j<=i+24;j++){
        if(stopTitle.test(rows[j])||/^(?:shipment information|carrier fees|rate confirmation agreement)/i.test(rows[j]))break;
        block.push(rows[j]);
        // Right-column cells can be interleaved between the facility and street.
        if(page.lines[j].box?.x>x+.30||/^(?:(?:shipper|consignee) references|instructions|pickup\/delivery number)\s*:/i.test(rows[j]))continue;
        left.push(rows[j].replace(/\b([A-Z]{2}) USA? (\d{5}(?:-\d{4})?)$/i,'$1 $2'));
      }
      const field=(pattern,label)=>one(values(block,pattern),kind+' '+label);
      const schedule=[field(/^expected date:\s*(.+)$/i,'date'),field(/^shipping\/receiving hours:\s*(.+)$/i,'hours'),
        field(/^appointment time:\s*((?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[AP]M)?)$/i,'appointment time'),
        field(/^(appointment required:\s*(?:yes|no))$/i,'appointment')].filter(Boolean).join(' · ');
      stops.push({index:Number(title[2]),kind,...addressBlock(left),schedule,
        reference:field(/^pickup\/delivery number:\s*([\w./-]+)$/i,'reference'),
        detail:values(block,/^instructions:\s*(.+)$/i).join('\n')});
    }
  }
  if(stops.length&&(stops[0].kind!=='pickup'||stops.at(-1).kind!=='delivery'||stops.some((stop,i)=>stop.index!==i+1)))return null;
  return stops.map(({index,...stop})=>stop);
}

// Rejoin wrapped operational paragraphs on their own terms page. A line
// beginning "detention, storage, ..." inside a price clause is not a policy.
export function carrierClauses(pages){
  const clauses=[];
  for(const page of pages){
    const rows=page.lines.map(l=>trusted(page,l));
    const start=rows.findIndex(row=>agreement.test(row));
    if(start<0)continue;
    for(let i=start+1;i<rows.length;i++){
      if(!/^(?:POD & backup|To collect detention|Check calls must|If pickup or delivery|The driver is responsible for|Failure to .*tracking|No drivers are authorized)\b/i.test(rows[i]))continue;
      let text=rows[i];
      while(!/[.!?]$/.test(text)&&rows[i+1]&&/^[a-z]/.test(rows[i+1])&&text.length<1400)text+=' '+rows[++i];
      clauses.push(text);
    }
  }
  return clauses;
}
