// Read labels within one page and one observation. Never join across adjacent
// stops, PDF pages, or a native text layer and its OCR copy.
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';

const order=/^(?:(?:broker|carrier)\s+)?(?:load|trip|shipment|order|dispatch)\s*(?:#|number\b|num\b|no\b\.?|id\b|:)\s*[:#]?\s*([A-Z0-9._/-]*\d[A-Z0-9._/-]*)$/i;
const broker=/^(?:freight broker|broker(?: name| company)?|brokerage(?: name)?)\s*[:=-]\s*(.{2,100})$/i;
const email=/^(?:dispatch(?:er)?|operations|load contact|broker)\s+e-?mail\s*[:=-]\s*([\w.+-]+@[\w.-]+\.[a-z]{2,})$/i;
const rate=/^(?:total (?:agreed )?(?:carrier (?:pay|rate|compensation)|pay to carrier|due to carrier|load pay)|all[ -]in (?:carrier )?rate|agreed carrier rate)\s*[:=-]?\s*((?:USD\s*)?\$?\s*\d[\d,]*\.\d\d(?:\s*USD)?)$/i;
const stop=/^(?:stop\s*#?\d+\s*[-–:]?\s*)?(?:shipper|consignee|pick[ -]?up|delivery|receiver|origin|destination|load at|unload at|ship from|ship to|PU|DEL)\b/i;
const label=/^(?:(?:(?:broker|carrier)\s+)?(?:load|trip|shipment|order|dispatch)\s*(?:#|number|num|no\.?|id|:)|freight broker|broker(?: name| company)?|brokerage(?: name)?|(?:dispatch(?:er)?|operations|load contact|broker)\s+e-?mail|total (?:agreed )?(?:carrier (?:pay|rate|compensation)|pay to carrier|due to carrier|load pay)|all[ -]in (?:carrier )?rate|agreed carrier rate)\s*[:#]?$/i;

function rightCell(cells,cell){
  const a=cell.box;
  if(!a)return null;
  const right=cells.filter(c=>{
    const b=c.box;
    return b&&c!==cell&&b.x>=a.x+a.width-.003&&b.x-a.x-a.width<.32&&
      Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>=.5*Math.min(a.height,b.height);
  }).sort((u,v)=>u.box.x-v.box.x);
  // A neighboring column label, including a PO or fee, breaks the association.
  if(right.length>1&&!/[:#]$/.test(right[1].text))return null;
  return right[0];
}

export function rateFormLabels(readings){
  const ids=[],brokers=[],emails=[],totals=[];
  for(const page of readings){
    const strong=c=>page.source==='pdf'||c.confidence>=.88;
    let header=true;
    for(const cell of page.lines){
      const text=cell.text.trim();
      if(stop.test(text))header=false;
      if(!strong(cell))continue;
      const next=label.test(text)&&rightCell(page.lines,cell);
      const row=next&&strong(next)&&!/^((?:P\.?O\.?|ref|pickup|delivery|fee|penalty|deduction|accessorial|invoice)\b|\/)/i.test(next.text)?text.replace(/:$/,'')+': '+next.text.trim():text;
      const id=header&&row.match(order)?.[1];
      if(id&&!/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(id))ids.push(id);
      const party=header&&row.match(broker)?.[1];
      if(party&&isDocumentParty(party)&&!/[<>:@]/.test(party))brokers.push(party);
      const address=header&&row.match(email)?.[1];
      if(address&&!/(?:billing|payables?|invoic|accounting|noreply)/i.test(address))emails.push(address);
      const amount=row.match(rate)?.[1];
      if(amount)totals.push(amount.replace(/^USD\s*|\s*USD$/gi,'').replace(/^\$\s*/,''));
    }
  }
  return {ids,brokers,emails,totals};
}
