// A matching view for provider context only; source observations and field
// evidence stay intact. Repeated phone-OCR views must not crowd out a footer.
export function boundedOcrContext(observations=[],limit=6000){
 const prior=new Set(),parts=[];
 for(const observation of observations){
  const lines=(observation.lines||[]).map(line=>String(line.text||''));
  const unique=lines.filter(line=>line.trim()&&!prior.has(line.trim()));
  if(unique.length)parts.push(unique.join('\n'));
  for(const line of lines)if(line.trim())prior.add(line.trim());
 }
 const text=parts.join('\n');
 if(text.length<=limit)return text;
 const gap='\n[OCR text omitted]\n',head=Math.floor((limit-gap.length)*.7),tail=limit-gap.length-head;
 return text.slice(0,head)+gap+text.slice(-tail);
}

// OCR complements the original image. Keep literal lines for evidence and
// never rewrite the page, guess a value, or copy data from another document.
const freightTitle=/^[|=*\s-]*(?:(?:straight|master|uniform|short form|original|VICS)\s+)*(?:bill\s+of\s+lading?|proof\s+of\s+delivery|(?:carrier\s+)?rate\s+conf(?:irmation)?|carrier\s+confirmation|B\/?O\/?L|POD)\b|\bVICS BILL OF LADING?\b/i;
const reference=/^(?:(?:customer|shipper|carrier|broker|master|purchase|order|pickup|pickup order)\s+)?(?:B\/?O\/?L|P\.?\s*O\.?|purchase order|load|order reference|seal|trailer|shipment|delivery|reference|pick[ -]?up)\s*(?:no\b|num(?:ber)?\b|#|:|[A-Z]*[-\d])/i;
const receipt=/\b(?:received by|delivered to|(?:customer|receiver|consignee|recipient|driver)\s+(?:sign(?:ed|ature)?|stamp(?:ed)?)|signed by|unloaded (?:&|and) signed out|delivery receipt|delivered on|damaged|damage\s+(?:noted|reported)|shortage|short\s+\d+|\d+\s+short|refused|rejected|overage|exceptions?(?=\s*:)|OS\s*&\s*D)\b/i;
const schedule=/^(?:date(?!\s+(?:ordered|entered))|ship(?:ped)? date|pick[ -]?up|delivery(?!\s+instructions)|del[ .-]?appt|appointment|arrival|departure|in time|out time|time (?:in|out))\b/i;
const party=/^(?:ship\s+(?:from|to)|shipper|consignee|carrier|broker|origin|destination|stop\s*#?\s*\d+)\s*(?:$|[:#-]|name\b)/i;
const rateLine=/^(?:total (?:carrier )?(?:pay|rate|amount|compensation)|carrier (?:pay|rate)|agreed rate|line ?haul|fuel surcharge|detention|layover|lumper|TONU|special instructions)\b/i;
const discard=/@|https?:|\b(?:phone|fax|email|tel|telephone|UPC|SKU|remit|terms and conditions|freight terms|must|shall|please)\b|(?:\(\d{3}\)|\b\d{3}[-. ])\s*\d{3}[-. ]\d{4}\b/i;
const literal=/^(?=.{2,40}$)(?=.*\d)(?:[$#]?\s*)?[\dA-Z][\dA-Z.,\/:#-]*(?:\s+(?:AM|PM|USD|CST|EST|PST))?$/i;

export function focusedOcrContext(observations=[],kind,limit=6000){
  const views=observations.filter(o=>o.source!=='ai');
  const lines=views.map(o=>(o.lines||[]).flatMap(l=>String(l.text||'').split(/\r?\n/)).map(s=>s.trim()));
  const freight=['bol','pod','rate_confirmation'].includes(kind);
  if(!freight&&(![undefined,null,'','unknown','other','receipt','other_expense'].includes(kind)||!lines.some(view=>view.some(s=>freightTitle.test(s)))))return boundedOcrContext(views,limit);
  const rate=kind==='rate_confirmation'||lines.some(view=>view.some(s=>/\b(?:rate\s+conf|carrier confirmation)/i.test(s)));
  const keep=new Map();
  for(const view of lines){
    let until=-1,poUntil=-1,poLabel='';
    for(const [index,line] of view.entries()){
      if(!line||line.length>180||discard.test(line))continue;
      const label=freightTitle.test(line)||reference.test(line)||schedule.test(line)||rate&&rateLine.test(line);
      const urgent=receipt.test(line);
      const poCell=index<=poUntil&&/^\d{8,16}$/.test(line);
      const cell=index<=until&&literal.test(line)||poCell;
      // Phone OCR separates table captions and values. Do not offer a naked
      // number from a product row as context for a distant reference.
      if(/^customer\s+p\.?o\.?\s*#$/i.test(line)){poUntil=index+7;poLabel=line;}
      if(label&&!/\d/.test(line)&&(!freightTitle.test(line)||/VICS|no\b|#|^B\/?O\/?L\b/i.test(line))){
        until=index+(/VICS|TRAILER|SEAL|DATE SHIPPED/i.test(line)?4:1);
      }
      if(!label&&!urgent&&!cell&&!party.test(line))continue;
      if(!keep.has(line)){
        // A duplicate phone pass can be the only one with a legible value.
        // Keep its table caption close by when de-duplicating the other rows.
        if(poCell&&keep.has(poLabel)&&keep.size-keep.get(poLabel).index>7)keep.delete(poLabel);
        if(poCell&&!keep.has(poLabel))keep.set(poLabel,{line:poLabel,priority:0,index:keep.size});
        keep.set(line,{line,priority:urgent||freightTitle.test(line)||cell?0:label?1:2,index:keep.size});
      }
    }
  }
  const chosen=[];
  let space=Math.min(1600,limit);
  for(const item of [...keep.values()].sort((a,b)=>a.priority-b.priority)){
    const size=item.line.length+(chosen.length?1:0);
    if(size>space)continue;
    chosen.push(item);space-=size;
  }
  return chosen.sort((a,b)=>a.index-b.index).map(item=>item.line).join('\n');
}
