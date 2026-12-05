import {receiptAmountLabels} from './receiptEvidence.js';

const labelText={...receiptAmountLabels,subtotal:'SUBTOTAL|SUB TOTAL',tax:'TAX|SALES TAX',tip:'TIP|GRATUITY'};
const labels=Object.fromEntries(Object.entries(labelText).map(([key,text])=>[key,new RegExp('^\\s*(?:'+text+')\\s*:?\\s*$','i')]));
// A bare count, card ending or change amount cannot become a receipt price.
const amount=/^\s*((?:(?:USD|EUR|GBP|CAD|AUD|CHF|[$€£])\s*\d[\d.,]*[.,]\d{2}|\d[\d.,]*[.,]\d{2}\s*(?:USD|EUR|GBP|CAD|AUD|CHF)))\s*$/id;
const sameRow=(a,b)=>{
  const small=Math.min(a.height,b.height),large=Math.max(a.height,b.height);
  const overlap=Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y);
  return small>0 && large<=small*1.9 && overlap>=small*.5 &&
    Math.abs(a.y+a.height/2-b.y-b.height/2)<=small*.6;
};
const clear=line=>line.confidence!=null&&line.confidence>=.8;

// Tesseract can sort a skewed right-hand price ahead of its left-hand label.
// Work separately in each pass's coordinates; compare only the printed amount
// across passes. Preserve both original line references for the source view.
export function receiptRowMatches(page,key){
  const matches=[];
  for(const observation of page.observations){
    if(!observation.sourceImageId)continue;
    const lines=observation.lines.filter(line=>line.box&&line.text.trim());
    const anchors=lines.filter(line=>labels[key].test(line.text));
    for(const labelLine of anchors){
      const label=labelLine.box;
      const right=lines.filter(line=>line.box.x>=label.x+label.width-.003 && sameRow(label,line.box));
      const prices=right.filter(line=>amount.test(line.text));
      for(const line of prices){
        const range=amount.exec(line.text).indices[1];
        const intervenes=right.some(other=>other!==line&&other.box.x<=line.box.x+line.box.width && /[\p{L}\p{N}$€£]/u.test(other.text));
        const shared=lines.some(other=>other!==labelLine&&other!==line&&other.box.x<line.box.x
          &&sameRow(other.box,line.box)&&Object.values(labels).some(pattern=>pattern.test(other.text)));
        const ambiguous=anchors.length!==1||prices.length!==1||intervenes||shared;
        matches.push({observation,line,labelLine,start:range[0],end:range[1],supportMethod:'receipt_amount_same_row',
          issue:ambiguous?'ambiguous_receipt_row':'layout_needs_review'});
      }
    }
  }
  const byValue=new Map();
  for(const match of matches){
    if(match.issue!=='layout_needs_review'||!clear(match.line)||!clear(match.labelLine))continue;
    const printed=match.line.text.trim().replace(/\s+/g,'').toUpperCase();
    if(!byValue.has(printed))byValue.set(printed,new Set());
    byValue.get(printed).add(match.observation.sourceImageId);
  }
  for(const match of matches){
    const printed=match.line.text.trim().replace(/\s+/g,'').toUpperCase();
    if(match.issue==='layout_needs_review'&&clear(match.line)&&clear(match.labelLine)&&byValue.get(printed)?.size>=2)delete match.issue;
  }
  return matches;
}
