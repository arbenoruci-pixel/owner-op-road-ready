import {rateHeading,totalRateSignal} from '../../packages/smart-reader-core/src/rateVocabulary.js';

// Rank the local text only. Repeated headers or repeated OCR lines count once.
const signals=[
  rateHeading,
  totalRateSignal,
  /^(?:load|order|shipment|trip|dispatch|PRO|TQL P\.?O\.?)\s*(?:#|number\b|no\b\.?|id\b|:)\s*[:#]?\s*[\w./-]*\d/i,
  /^(?:shipper(?: pickup)?|pick[ -]?up|origin|ship from|PU\s*\d+\s+name)(?:$|\s*[:#(]|\s+\d|\s+(?:address|appointment)\b)/i,
  /^(?:consignee(?: delivery)?|delivery|deliver to|receiver|destination|ship to|SO\s*\d+\s+name)(?:$|\s*[:#(]|\s+\d|\s+(?:address|appointment)\b)/i,
  /^(?:stop\s*(?:#?\d+|details)\b|arrive between\s*:)/i,
];

export function rateReviewPage(pages){
  let best=1,score=0;
  for(const [i,text] of pages.entries()){
    const rows=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const hits=signals.filter(pattern=>rows.some(row=>pattern.test(row))).length;
    if(hits>score){best=i+1;score=hits;}
  }
  return best;
}
