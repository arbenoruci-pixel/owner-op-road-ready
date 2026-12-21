import {normalizeValue} from './profiles.js';

// Some straight BOLs print the VICS number under a separate footer caption.
// Require the form on one read. Neither a billing reference nor AI is proof.
const caption=/^VICS\s+BILL\s+OF\s+LADING\s*$/i;
const shipTo=/^SHIP\s+TO\s*:?\s*$/i;
const heading=/^\s*[|=]?\s*STRAIGHT BILL OF LADING\s*[-–—~:]?\s*OR[I1L]GINAL\s*[-–—:]{0,2}\s*NOT NEGOTIABLE\s*$/i;
export function vicsHeader(lines){
  const title=lines.find(l=>l.box?.y<.25&&heading.test(l.text));
  if(!title)return null;
  const label=lines.find(l=>l.box?.y>.5&&caption.test(l.text)&&l.confidence>=.8);
  const to=lines.find(l=>l.box?.y<.5&&shipTo.test(l.text));
  return label&&to?[title,label,to]:null;
}

// Read only the cell directly beneath its own label, never the neighboring
// delivery number, order date, billing reference, or Sold To column.
const columns={
  bolNumber:{label:/^VICS\s+BILL\s+OF\s+LADING?\s*$/i,value:/^[0-9OIL]{16,18}$/i,gap:.026,footer:true},
  poNumber:{label:/^CUSTOMER\s+P[.,]?O\.?\s*#$/i,value:/^\d{5,20}$/,gap:.022},
  sealNumber:{label:/^[|\s]*SEAL\s+NO\.?$/i,value:/^\d{3,15}$/,gap:.022,footer:true},
  trailerNumber:{label:/^TRAILER\s*#$/i,value:/^\d{2,12}$/,gap:.022,footer:true},
  consignee:{label:shipTo,value:/^\p{L}[\p{L}\d &.,'’-]{2,75}$/u,gap:.018},
};

// Copy checkboxes and column headings can look like inline fields to the
// general reader. Leave actual labeled values, including disagreements.
function isFormLabel(key,{line,labelLine,issue,observation}){
  const text=line.text.trim();
  if(key==='consignee')return /^SHIP TO NO\.?$/i.test(text)
    ||(line.box?.y>.8&&line.confidence!=null&&line.confidence<.5&&/^TO:\s*[A-Z0-9]{1,6}$/i.test(text)&&/\d/.test(text));
  if(key==='carrier'){
    if(/^CARRIER\s*\|\s*PACKING(?: LIST)?$/i.test(text))return true;
    // Only discard a clipped copy legend when the Shipper box is present
    // on the same header row. PAC can also be a legitimate carrier.
    const copyRow=l=>l.box?.x>.65&&l.box.y<.12&&/\bLIST\s*[|\[]\s*SHIPPER$/i.test(l.text);
    return line.box?.x>.65&&line.box.y<.12
      &&/^CARRIER\s+(?:\|?\s*PAC(?:K(?:ING)?)?|[A-Z]+\s+LIST\s*[|\[]\s*SHIPPER)$/i.test(text)
      &&observation.lines.some(l=>copyRow(l)&&Math.abs(l.box.y-line.box.y)<.02);
  }
  if(key==='shipper')return issue==='layout_needs_review'&&labelLine?.box?.x>.7&&labelLine.box.y<.12
    &&/^\[?SHIPPER$/i.test(labelLine.text)&&line.box?.y<.12&&line.confidence<.8;
  if(key==='trailerNumber')return /^SEAL NO\.?$/i.test(text);
  return key==='documentDate'&&/^DATE (?:ORDERED|ENTERED|RECEIVED)\b/i.test(text);
}

// A date can share a line with adjacent checkboxes. Keep its literal range
// as a review candidate only, even when the same date is printed repeatedly.
function shippedDates(page,matches){
  for(const observation of page.observations){
    const labels=observation.lines.filter(l=>l.box?.y>.5&&l.confidence>=.8&&/^DATE SHIPPED\s*\|?$/i.test(l.text));
    if(labels.length!==1)continue;
    const [labelLine]=labels,a=labelLine.box;
    for(const line of observation.lines){
      const b=line.box;
      if(!b||b.y<=a.y||b.y-a.y>.022||Math.abs(b.x+b.width-a.x-a.width)>.025)continue;
      const date=/(?:^|\s)(\d{2}\/\d{2}\/\d{4})\s*$/d.exec(line.text);
      if(!date||line.confidence<.5||normalizeValue('date',date[1]).issue==='invalid_date')continue;
      const [start,end]=date.indices[1];
      matches.push({observation,labelLine,line,start,end,issue:'layout_needs_review',supportMethod:'vics_shipped_date'});
    }
  }
}

export function vicsMatches(page,key,matches){
  if(!page.observations.some(o=>vicsHeader(o.lines)))return;
  for(let i=matches.length-1;i>=0;i--)if(isFormLabel(key,matches[i]))matches.splice(i,1);
  if(key==='documentDate')return shippedDates(page,matches);
  const column=columns[key],reads=[];
  if(!column)return;
  for(const observation of page.observations){
    const {lines,sourceImageId}=observation;
    if(!sourceImageId)continue;
    const labels=lines.filter(l=>l.box&&(column.footer?l.box.y>.5:l.box.y<.5)&&column.label.test(l.text));
    for(const labelLine of labels){
      const a=labelLine.box;
      for(const line of lines){
        const b=line.box;
        if(!b||Math.abs(b.x-a.x)>=.012||b.y-a.y<=.004||b.y-a.y>=column.gap||!column.value.test(line.text))continue;
        // Punctuation frequently weakens the PO caption. Require two literal
        // customer labels and two high-confidence digit strings in that case.
        const clear=key==='poNumber'?labelLine.confidence>=.6&&line.confidence>=.9
          :labelLine.confidence>=.8&&line.confidence>=.8;
        if(key==='consignee'&&!clear)continue;
        const strong=clear&&labels.length===1&&(key!=='bolNumber'||/^\d{17}$/.test(line.text));
        reads.push({observation,line,labelLine,start:0,end:line.text.length,strong,
          supportMethod:'vics_column',issue:'layout_needs_review'});
      }
    }
  }
  // Count distinct source images on this page only. Never repair digits,
  // strip leading zeroes or resolve a disagreement by majority vote.
  const strongImages=new Set(reads.filter(r=>r.strong).map(r=>r.observation.sourceImageId));
  // A clipped final G may corroborate a number, never establish it alone.
  const agreed=strongImages.size>=2&&new Set(reads.map(r=>r.line.text)).size===1
    &&(key!=='bolNumber'||reads.some(r=>r.strong&&caption.test(r.labelLine.text)));
  for(const {strong,...match} of reads){
    if(agreed&&strong)delete match.issue;
    matches.push(match);
  }
}
