import {evidenceFor} from './input.js';
import {normalizeBolMeasurement} from './bolMeasurements.js';

const header=/^\s*(?:QTY\.?|QUANTITY)\s+TYPE\s+WEIGHT\s*$/i;
const item=/^\s*([\d,]+)\s+(BOX(?:ES)?|CARTONS?|CASES?|PALLETS?|PIECES?|CRATES?)\s+([\d,.]+\s*(?:LBS?|KGS?))\.?\s*$/id;
const center=({box})=>box.y+box.height/2;
const sameRow=(a,b)=>Math.abs(center(a)-center(b))<=Math.min(a.box.height,b.box.height)*.55;
const textOf=cells=>cells.map(cell=>cell.text).join(' ');
const reliable=cell=>cell.confidence==null||cell.confidence>=.7;

// Keep geometry local to one OCR pass. Adjacent columns (such as dimensions)
// are outside the QTY / TYPE / WEIGHT band and must never supply a number.
function table(observation){
  const {lines}=observation;
  const starts=lines.filter(line=>/^\s*(?:QTY|QUANTITY|QY)\b/i.test(line.text));
  if(starts.length!==1)return null;
  const start=starts[0],rows=[];
  if(!start.box){
    if(!header.test(start.text)||lines.some(line=>line.box))return null;
    for(const line of lines.slice(lines.indexOf(start)+1)){
      if(!line.text.trim())break;
      if(!/^\s*\d/.test(line.text)&&!/\b(?:BOX(?:ES)?|LBS?|KGS?)\b/i.test(line.text))break;
      rows.push([line]);
    }
    return {labels:[start],rows};
  }
  const byX=(a,b)=>a.box.x-b.box.x;
  const peers=lines.filter(line=>line.box&&line.box.x>=start.box.x&&sameRow(start,line)).sort(byX);
  // OCR can drop the t in Qty. Require three aligned cells on each
  // affected row. A merged Type/Weight needs a second complete read.
  const clipped=/^\s*QY\s*$/i.test(start.text);
  const labels=[1,2,3].map(n=>peers.slice(0,n)).find(cells=>header.test(clipped?'Qty '+textOf(cells.slice(1)):textOf(cells)));
  if(!labels||/^(?:EACH|PER|UNIT|EA\b)/i.test(peers[labels.length]?.text.trim()||''))return null;
  const last=labels.at(-1).box,left=start.box.x-.02,right=last.x+last.width+.02;
  const below=lines.filter(line=>line.box&&line.box.x>=left&&line.box.x<right
    &&center(line)>center(start)&&!sameRow(start,line)&&line.text.trim()).sort((a,b)=>center(a)-center(b));
  let previous=start;
  for(const line of below){
    if(center(line)-center(previous)>Math.max(.035,start.box.height*2.5))break;
    if(!rows.length||!sameRow(rows.at(-1)[0],line))rows.push([]);
    rows.at(-1).push(line);
    previous=line;
  }
  rows.forEach(row=>row.sort(byX));
  if(clipped&&rows.some(row=>row.length!==3||labels.some((label,i)=>Math.abs(row[i].box.x-label.box.x)>.018)))return null;
  return {labels,rows,clipped};
}

// Slice original tokens rather than presenting a sum as printed text. A row
// can be one OCR line, several cells, or a quantity followed by "Box 500 LB".
function readTable(page,observation){
  const data=table(observation);
  if(!data||data.rows.length<2)return null;
  const independent=data.labels.every(reliable)&&(!data.clipped||data.labels.length===3);
  if(!independent&&data.labels.some(label=>!label.box||label.confidence!=null&&label.confidence<.45))return null;
  const proof=(line,start=0,end=line.text.length)=>({...evidenceFor(page,observation,line,start,end),supportMethod:'sum_item_rows'});
  const rows=[];
  for(const cells of data.rows){
    const match=item.exec(textOf(cells));
    if(!match||!cells.every(reliable))return null;
    const count=Number(normalizeBolMeasurement('count',match[1]).value);
    const weight=normalizeBolMeasurement('shipping_weight',match[3]);
    if(!count||weight.issue||!weight.thousandths)return null;
    const type=match[2].toLowerCase().replace(/(?:boxes|box)$/,'box').replace(/s$/,'');
    if(rows.length&&(rows[0].unit!==weight.unit||rows[0].type!==type))return null;
    const tokens=([start,end])=>{
      let offset=0;
      return cells.flatMap(line=>{
        const from=Math.max(0,start-offset),to=Math.min(line.text.length,end-offset);
        offset+=line.text.length+1;
        return to>from?[proof(line,from,to)]:[];
      });
    };
    rows.push({count,type,unit:weight.unit,thousandths:weight.thousandths,
      totalUnits:tokens(match.indices[1]),weight:tokens(match.indices[3]),typeProof:tokens(match.indices[2])});
  }
  return {rows,independent,intact:!data.clipped,image:observation.sourceImageId,
    labels:[...data.labels.map(line=>proof(line)),...rows.flatMap(row=>row.typeProof)]};
}

export function withBolRowTotals(fields,pages){
  // Never aggregate across pages or stack duplicate passes. A printed total,
  // even if damaged or disputed, retains its original review path.
  const missing=key=>fields[key]?.status==='missing'&&!fields[key].correction&&!fields[key].candidates.length;
  if(pages.length!==1||!missing('weight')&&!missing('totalUnits'))return fields;
  const [page]=pages,reads=page.observations.map(o=>readTable(page,o)).filter(Boolean);
  if(!reads.length||new Set(reads.map(read=>JSON.stringify(read.rows.map(r=>[r.count,r.type,r.thousandths,r.unit])))).size!==1)return fields;
  // Weak headers alone cannot establish a table. Both passes must read
  // every row identically, and one must retain the complete heading.
  if(!reads.some(r=>r.independent)&&(!reads.some(r=>r.intact)||new Set(reads.map(r=>r.image).filter(Boolean)).size<2))return fields;
  const {rows}=reads[0],{unit,type}=rows[0];
  const total=rows.reduce((sum,row)=>sum+row.thousandths,0),count=rows.reduce((sum,row)=>sum+row.count,0);
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(count))return fields;
  const result={...fields},plural=type==='box'?'boxes':type+'s';
  for(const key of ['weight','totalUnits']){
    if(!missing(key))continue;
    const weight=key==='weight',value=weight?total/1000+' '+unit:String(count);
    const label=weight?'Weight':'Total '+plural;
    const calculation={method:'sum_item_rows',unit:weight?unit:plural,terms:rows.map(row=>weight?row.thousandths/1000:row.count)};
    const evidence=reads.flatMap(read=>read.rows.flatMap(row=>row[key]));
    const candidate={rawValue:null,value,evidence,labelEvidence:reads.flatMap(read=>read.labels)};
    result[key]={...fields[key],label:label+' (calculated from page rows)',value,status:'supported',calculation,candidates:[candidate]};
  }
  return result;
}
