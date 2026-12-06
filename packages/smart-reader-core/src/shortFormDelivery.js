import {shortFormHeader} from './shortFormFields.js';
import {evidenceFor} from './input.js';

// On some LTL originals the receiver writes a name and date in the blank
// space between the freight rows and the carrier liability box. This is a
// prompt to inspect a possible POD, never proof of a signature or a date.
const monthNote=/^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:\d{1,2}[a-z]{0,3}|[a-z]{1,3})$/i;
export function shortFormDeliveryNote(page){
  for(const observation of page.observations){
    const {lines}=observation,header=shortFormHeader(lines);
    if(!header)continue;
    const footer=lines.find(l=>l.box?.y>.65&&/^carrier['’]?s\s+liability\b/i.test(l.text.trim()));
    if(!footer)continue;
    const rows=lines.filter(l=>l.box&&l.box.y>.25&&l.box.y<footer.box.y&&/^(?:\d+\s+)?(?:box(?:es)?\s+)?[\d,.]+\s*(?:lbs?|kgs?)\.?$/i.test(l.text.trim()));
    if(!rows.length)continue;
    const bottom=Math.max(...rows.map(l=>l.box.y+l.box.height));
    const space=lines.filter(l=>l.box&&l.box.y>bottom+.025&&l.box.y+l.box.height<footer.box.y-.02);
    if(space.some(l=>/\b(?:pickup|pick up|shipper|driver|carrier|appointment|scheduled|due|requested|expected|unsigned|refused|pending)\b/i.test(l.text)))continue;
    const note=space.find(l=>monthNote.test(l.text.trim())&&l.box.x>.2&&l.box.width<.32);
    const name=note&&space.find(l=>l!==note&&l.box.x+l.box.width<note.box.x&&Math.abs(l.box.y-note.box.y)<.025
      &&l.box.width>.025&&/[a-z]{2}/i.test(l.text)&&l.confidence!=null&&l.confidence<.8);
    if(!name)continue;
    const proof=l=>evidenceFor(page,observation,l,0,l.text.length);
    return {reason:'possible_delivery_note',evidence:[name,note].map(proof)};
  }
  return null;
}

// A printed page counter describes this source, not a complete load packet.
// OCR sometimes joins "1 of" into "10f". This never renumbers stored pages.
export function partialShippingPage(page){
  const counters=new Map();
  for(const observation of page?.observations||[]){
    for(const line of observation.lines){
      if(line.confidence!=null&&line.confidence<.8||line.box&&line.box.y>.3)continue;
      const match=/^\s*page\s+(\d{1,3})\s*(?:[o0]f|\/)\s*(\d{1,3})\s*$/i.exec(line.text);
      if(!match)continue;
      const current=Number(match[1]),total=Number(match[2]);
      if(current>0&&current<=total&&total>1&&total<=200)counters.set(current+'/'+total,{current,total});
    }
  }
  return counters.size===1?[...counters.values()][0]:null;
}
