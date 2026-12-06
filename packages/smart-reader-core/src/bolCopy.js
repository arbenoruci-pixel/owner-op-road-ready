import {evidenceFor} from './input.js';
import {normalizeBolMeasurement} from './bolMeasurements.js';

// Domestic BOL copies have a shipper reference above the consignee column.
// Keep each read's geometry independent. Text about required signatures or
// payment in the lower half never establishes delivery.
const strong=l=>l.confidence>=.8;
const at=(l,left,right,top,bottom)=>l.box&&l.box.x>=left&&l.box.x<=right&&l.box.y>=top&&l.box.y<=bottom;
const near=(a,b,dy)=>Math.abs(a.box.y-b.box.y)<dy;
const totalRow=({box:a},{box:b})=>Math.abs(a.y+a.height/2-b.y-b.height/2)<Math.min(a.height,b.height)*.6;
const shipperNo=/^[|\s]*SHIPPER['’]?S?\s+NO[.,:#-]?\s*$/i;
const city=/^([A-Z][A-Z .'-]+,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?)$/i;
const number=/^\d{5,14}$/;
const pounds=/^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?:\s*(?:LBS?|KGS?))?$/i;
function headerNumber(lines){
  const head=lines.filter(l=>at(l,.68,.95,0,.1));
  const label=head.find(l=>shipperNo.test(l.text)||/^SHIPPE(?:R)?$/i.test(l.text)&&strong(l)&&head.some(r=>
    r.box.x>l.box.x&&r.box.x-l.box.x<.09&&near(l,r,.012)&&/^(?:R['’]?S|SS|S)\s+NO\.?$/i.test(r.text)));
  if(!label)return null;
  const ids=head.filter(l=>number.test(l.text)&&strong(l)&&Math.abs(label.box.x-l.box.x)<.05&&
    l.box.y>label.box.y&&l.box.y-label.box.y<.045);
  return ids.length===1?ids[0]:null;
}

// Preserve a leading zero only when it is present on the stronger full
// original and the short read is missing exactly its leftmost character.
function clippedZero(full,short){
  const a=full.box,b=short.box;
  if(full.text!=='0'+short.text||full.confidence<.95||full.confidence<=short.confidence)return false;
  const digit=a.width/full.text.length;
  return near(full,short,.005)&&Math.abs(a.x+a.width-b.x-b.width)<digit*.25&&Math.abs(b.x-a.x-digit)<digit*.25;
}

export function bolCopy(page){
  const reads=page.observations.filter(o=>o.sourceImageId&&o.lines.length);
  if(reads.length<2)return null;
  const result={shipperNumber:null,shipDate:null,destination:null,shipper:null,poNumber:null,weight:null,totalUnits:null,receiverReview:false,evidence:{}};
  const found={},headers=[],anchors=new Set();
  let title=false,torn=false,terms=false,packageColumn=false,hasTotal=false;
  for(const o of reads){
    const lines=o.lines.filter(l=>l.box),header=headerNumber(lines);
    const add=(key,l,value=l.text,start=0,end=l.text.length)=>{
      (found[key]??=[]).push({value,ref:evidenceFor(page,o,l,start,end)});
    };
    const dateLabel=lines.find(l=>at(l,.48,.76,.015,.10)&&strong(l)&&/^DATE:?$/i.test(l.text));
    const destLabel=lines.find(l=>at(l,.35,.65,.1,.24)&&strong(l)&&/^CONSIGNEE:?$/i.test(l.text));
    const top=lines.filter(l=>at(l,0,.49,0,.07));
    title ||= top.some(l=>/\bBILL OF LADING\s*[-–—:]?\s*COPY\b/i.test(l.text));
    torn ||= top.some(l=>/\b(?:L)?ADING\b/i.test(l.text))&&top.some(l=>/\bCOPY\b/i.test(l.text));
    terms ||= lines.some(l=>l.box.y>.5&&strong(l)&&/\bTRUCKERS? BILL OF LADING\b/i.test(l.text));
    if(header){
      headers.push({o,header});
      if(destLabel&&dateLabel)anchors.add(o.sourceImageId);
    }
    const from=lines.find(l=>at(l,0,.17,.10,.22)&&strong(l)&&/^SHIPPER:?$/i.test(l.text));
    const total=lines.find(l=>at(l,.25,.62,.29,.72)&&strong(l)&&/\bTOTAL WEIGHT\s*:?$/i.test(l.text));
    // A damaged total label may supply a second observation only when
    // another pass reads the complete label and exactly the same number.
    const weightLabel=total||lines.find(l=>at(l,.25,.62,.29,.72)&&l.confidence>=.7&&/[^A-Z]VAL WEIGHT\s*:?$/i.test(l.text));
    hasTotal ||= Boolean(total);
    packageColumn ||= lines.some(l=>at(l,0,.15,.20,.35)&&strong(l)&&/^PACKAGES\b/i.test(l.text));
    for(const l of lines){
      if(at(l,.10,.75,.30,.75)&&/^RECEIVER\s+PRINT\b/i.test(l.text)&&
        /[a-z]{2}/i.test(l.text.replace(/^RECEIVER\s+PRINT/i,'').replace(/\b(?:NAME|DATE|SIGNATURE|HERE|TIME|PLEASE|CLEARLY|OR|PRINT|SIGN|NOT|RECEIVED|REFUSED|UNSIGNED|PENDING)\b/ig,'')))add('receiverReview',l,true);
      if(!strong(l))continue;
      if(destLabel&&at(l,destLabel.box.x+.04,.9,destLabel.box.y,.265)&&city.test(l.text))add('destination',l);
      if(from&&near(l,from,.016)&&l.box.x>.12&&l.box.x+l.box.width<.51&&/^[\p{L}][^:|]{2,80}\b(?:INC|CORP|LLC|LTD|COMPANY|CO)\.?$/iu.test(l.text))add('shipper',l);
      if(dateLabel&&at(l,dateLabel.box.x-.025,dateLabel.box.x+.035,dateLabel.box.y,dateLabel.box.y+.035)){
        const m=/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/.exec(l.text);
        if(m){
          const iso=m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
          if(Number.isFinite(Date.parse(iso))&&new Date(iso).toISOString().slice(0,10)===iso)add('shipDate',l,iso);
        }
      }
      if(at(l,.14,.64,.21,.35)){
        const po=/^P\/?O\s*#\s*(\d{5,15})$/id.exec(l.text);
        if(po)add('poNumber',l,po[1],...po.indices[1]);
        if(number.test(l.text)&&lines.some(a=>strong(a)&&/^P\/?O\s*#$/i.test(a.text)&&near(l,a,.01)&&
          l.box.x>a.box.x&&l.box.x-a.box.x<.12))add('poNumber',l);
      }
      if(total&&totalRow(l,total)&&l.box.x<.14&&/^\d{1,6}$/.test(l.text))add('totalUnits',l);
      if(weightLabel&&totalRow(l,weightLabel)&&l.box.x>weightLabel.box.x+weightLabel.box.width&&l.box.x<.76&&pounds.test(l.text)){
        const unit=lines.find(u=>strong(u)&&near(l,u,.008)&&u.box.x>l.box.x+l.box.width-.005&&
          u.box.x-l.box.x-l.box.width<.06&&/^(?:LBS?|KGS?)$/i.test(u.text));
        const weight=normalizeBolMeasurement('shipping_weight',l.text+(unit?' '+unit.text:''));
        if(weight.value){
          add('weight',l,weight.numericValue);
          if(weight.unit)add('unit',unit||l,weight.unit);
        }
      }
    }
  }
  if(anchors.size<2||!(title||torn&&terms))return null;
  const best=headers.map(h=>h.header).sort((a,b)=>b.text.length-a.text.length||b.confidence-a.confidence)[0];
  if(headers.some(({header:l})=>l.text!==best.text&&!clippedZero(best,l)))return null;
  result.shipperNumber=best.text;
  result.evidence.shipperNumber=headers.filter(({header:l})=>l.text===best.text).map(({o,header:l})=>evidenceFor(page,o,l,0,l.text.length));
  const agreed=key=>{
    const rows=found[key]||[];
    if(new Set(rows.map(r=>r.ref.sourceImageId)).size<2||new Set(rows.map(r=>r.value)).size!==1)return;
    result[key]=rows[0].value;
    result.evidence[key]=rows.map(r=>r.ref);
  };
  agreed('destination');
  if(!result.destination)return null;
  agreed('shipDate');agreed('shipper');agreed('poNumber');
  if(packageColumn)agreed('totalUnits');
  if(hasTotal&&new Set(found.unit?.map(r=>r.value)).size===1){
    agreed('weight');
    if(result.weight){
      result.weight+=' '+found.unit[0].value;
      for(const {ref} of found.unit)if(!pounds.test(ref.quote))result.evidence.weight.push(ref);
    }
  }
  if(found.receiverReview?.length){
    result.receiverReview=true;
    result.evidence.receiverReview=found.receiverReview.map(r=>r.ref);
  }
  return result;
}
