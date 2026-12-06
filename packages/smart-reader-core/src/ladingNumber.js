import {evidenceFor} from './input.js';

const strong=l=>l.confidence>=.85;
const sameRow=(a,b)=>Math.min(a.box.y+a.box.height,b.box.y+b.box.height)-Math.max(a.box.y,b.box.y)
  >=.55*Math.min(a.box.height,b.box.height);
const rightOf=(a,b)=>b.box.x>=a.box.x+a.box.width&&sameRow(a,b);

// On this short form the title is at left, with "Lading No." and
// "Ship Date" stacked at right. Require the complete pattern in two images.
export function ladingNumber(page){
  const evidence=[],labelEvidence=[],values=new Set();
  for(const o of page.observations){
    if(!o.sourceImageId)continue;
    const top=o.lines.filter(l=>l.box&&l.box.y<.18&&l.box.height<.055);
    for(const l of top){
      const joined=/^(?:Lading|Luding) No\.?\s*:?\s+([A-Z0-9-]*\d[A-Z0-9-]*)$/i.exec(l.text);
      if(joined&&l.box.x>.5)values.add(joined[1]); // Can veto disagreement, never supplies a number.
    }
    const labels=top.filter(l=>l.box.x>.5&&/^Lading No\.?:?$/i.test(l.text));
    if(!labels.length)continue;
    if(labels.length!==1)return null;
    const [label]=labels,ids=top.filter(l=>rightOf(label,l)&&/[A-Z0-9]/i.test(l.text));
    if(ids.length!==1||!/^\d{6,20}$/.test(ids[0].text))return null;
    const [id]=ids;
    values.add(id.text);
    const dates=top.filter(l=>/^Ship Date:?$/i.test(l.text)&&Math.abs(l.box.x-label.box.x)<.025&&
      l.box.y>=Math.max(label.box.y+label.box.height,id.box.y+id.box.height)&&l.box.y-label.box.y<.055);
    const left=top.filter(l=>l.box.x+l.box.width<=label.box.x&&sameRow(l,label));
    const title=left.filter(l=>/^Straight Bill of Lading(?: Not Negotiable)?$/i.test(l.text));
    if(!title.length){
      const a=left.filter(l=>/^Straight Bill$/i.test(l.text)),b=left.filter(l=>/^of Lading$/i.test(l.text));
      if(a.length!==1||b.length!==1||!rightOf(a[0],b[0]))continue;
      title.push(a[0],b[0]);
    }else if(title.length!==1)return null;
    if(dates.length!==1||![...title,label,id,...dates].every(strong))continue;
    const ref=l=>evidenceFor(page,o,l,0,l.text.length);
    evidence.push(ref(id));
    labelEvidence.push(...[...title,label,...dates].map(ref));
  }
  if(values.size!==1||new Set(evidence.map(e=>e.sourceImageId)).size<2)return null;
  const value=evidence[0].quote;
  return {value,candidates:[{rawValue:value,value,evidence,labelEvidence}],evidence};
}
