import {evidenceFor} from './input.js';
import {isDocumentParty} from './fieldGuards.js';

// Two-column customer-order forms. Use the left addresses and right vehicle
// rows only in a complete header, never order line items or footer text.
const strong=l=>l.confidence>=.8;
const near=(a,b)=>Math.abs(a.box.x-b.box.x)<.018&&Math.abs(a.box.y-b.box.y)<.011;
const aligned=(a,b)=>Math.abs(a.box.y+a.box.height/2-b.box.y-b.box.height/2)<.009;
const distinct=refs=>new Set(refs.map(r=>r.sourceImageId)).size;
const id=/^(?=[A-Z0-9._/-]*\d)[A-Z0-9][A-Z0-9._/-]{1,39}$/i;
const bolLabel=/^(Bill\s+(?:of|pf|f)\s+)?Lading\s+(?:No\.?|Number|#)\s*:?\s*([A-Z0-9][A-Z0-9._/-]{1,39})?\s*$/id;
const fieldLabels={trailerNumber:/^Trailer\s+(?:No\.?|Number|#):?$/i,sealNumber:/^Seal\s+(?:No\.?|Number|#):?$/i,carrier:/^Car[rt]ier\s+Name:?$/i};
const optional={sealNumber:'Seal number',externalDocumentNumber:'External document number'};
function orderReads(page){
  const reads=[];
  for(const o of page.observations){
    const lines=o.lines.filter(l=>l.box&&l.box.height<.06);
    const title=lines.find(l=>l.box.y<.1&&/\bBILL OF LADING\b/i.test(l.text));
    const from=lines.find(l=>l.box.x<.24&&l.box.y<.2&&/^\s*\[?SHIP FROM\s*:?$/i.test(l.text));
    if(!title||!from||title.box.y>=from.box.y)continue;
    const order=lines.find(l=>strong(l)&&l.box.y>.25&&l.box.y<.65&&/^CUSTOMER ORDER INFORMATION$/i.test(l.text));
    const top=lines.filter(l=>l.box.y<(order?.box.y||.42));
    const right=top.filter(l=>l.box.x>.37&&l.box.x<.65&&l.box.y>title.box.y);
    const to=top.find(l=>l.box.x<.24&&l.box.y>from.box.y&&/^\s*\[?SHIP TO\s*:?$/i.test(l.text));
    const ref=(l,start=0,end=l.text.length)=>evidenceFor(page,o,l,start,end);
    reads.push({top,lines,right,from,to,title,order,ref});
  }
  if(distinct(reads.filter(r=>strong(r.title)).map(r=>r.ref(r.title)))<2||
    !reads.some(r=>r.order&&strong(r.from))||!reads.some(r=>r.to&&strong(r.to)))return [];
  return reads;
}

function numberedRows(reads){
  const results=[];
  for(const {right,top,from,ref} of reads)for(const label of right){
    const parts=bolLabel.exec(label.text);
    if(!parts||Math.abs(label.box.y-from.box.y)>.035)continue;
    const bill=!parts[1]&&right.find(l=>/^Bill$/i.test(l.text)&&l.box.x<label.box.x&&aligned(l,label));
    if(!parts[1]&&!bill)continue;
    const cells=parts[2]?[label]:top.filter(l=>l.box.x>=label.box.x+label.box.width&&aligned(l,label)&&id.test(l.text));
    if(cells.length!==1)continue;
    const ev=parts[2]?ref(label,...parts.indices[2]):ref(cells[0]);
    if(id.test(ev.quote))results.push({ev,labels:[ref(label),...(bill?[ref(bill)]:[])]});
  }
  return results;
}

// The first address line directly beneath a label must have a street below
// it and a second independent read. A leading grid line is excluded from
// the evidence slice only when the exact bare name occurs elsewhere.
function address(reads,side){
  for(const r of reads){
    const label=r[side];
    if(!label||!strong(label))continue;
    const block=r.top.filter(l=>Math.abs(l.box.x-label.box.x)<.025&&l.box.y>label.box.y&&l.box.y-label.box.y<.085).sort((a,b)=>a.box.y-b.box.y);
    const [name,street]=block;
    if(!name||!street||!strong(name)||!/^\d+\s+\S/.test(street.text)||name.box.y-label.box.y>.05||
       !isDocumentParty(name.text)||/^[\[|\d]/.test(name.text))continue;
    const evidence=[];
    for(const other of reads){
      const peers=other.top.filter(l=>near(l,name));
      if(peers.length!==1)continue;
      const [line]=peers;
      if(line.text.replace(/^[\[|]\s*/,'')!==name.text){if(strong(line))return;continue;}
      if(strong(line))evidence.push(other.ref(line,line.text.length-name.text.length));
    }
    if(distinct(evidence)>=2)return {value:name.text,evidence,labelEvidence:[r.ref(label),r.ref(street)]};
  }
}

function vehicle(reads,key){
  for(const r of reads){
    const label=r.right.find(l=>fieldLabels[key].test(l.text)&&l.box.y>.12);
    if(!label||key!=='carrier'&&!strong(label))continue;
    const cells=r.top.filter(l=>l.box.x>=label.box.x+label.box.width&&l.box.x<.86&&aligned(l,label));
    if(cells.length!==1||!strong(cells[0]))continue;
    const [cell]=cells;
    if(key==='carrier'?!isDocumentParty(cell.text):!id.test(cell.text))continue;
    const evidence=[];
    for(const other of reads){
      const peers=other.top.filter(l=>strong(l)&&near(l,cell));
      if(peers.some(l=>l.text!==cell.text)||other.right.some(l=>strong(l)&&near(l,label)&&
        Object.entries(fieldLabels).some(([k,re])=>k!==key&&re.test(l.text))))return;
      if(peers.length===1)evidence.push(other.ref(peers[0]));
    }
    const noisyCarrier=key==='carrier'&&(!strong(label)||!/^Carrier\b/i.test(label.text));
    if(noisyCarrier&&!['sealNumber','trailerNumber'].every(k=>r.right.some(l=>strong(l)&&l.box.y>cell.box.y&&fieldLabels[k].test(l.text))))continue;
    if(distinct(evidence)>=(noisyCarrier?3:2))return {value:cell.text,evidence,labelEvidence:[r.ref(label)]};
  }
}

function externalNumber(reads){
  const evidence=[],labelEvidence=[],values=new Set();
  for(const r of reads)for(const line of r.right){
    const m=/^\s*\|?\s*(?:Ext\p{L}{1,4}al\s+)?Document No\.?\s*:?\s*([A-Z0-9][A-Z0-9._/-]{1,39})$/idu.exec(line.text);
    if(!m||!id.test(m[1])||line.box.y<.13)continue;
    labelEvidence.push(r.ref(line));
    values.add(m[1]);
    if(strong(line))evidence.push(r.ref(line,...m.indices[1]));
  }
  if(distinct(evidence)>=2&&labelEvidence.some(e=>/^Ext/i.test(e.quote))&&values.size===1)
    return {value:evidence[0].quote,evidence,labelEvidence};
}

export function withOrderBolFields(fields,pages){
  if(pages.length!==1)return fields;
  const reads=orderReads(pages[0]),numbers=numberedRows(reads);
  if(distinct(numbers.map(n=>n.ev))<2)return fields;
  const next={...fields};
  const support=(key,candidate)=>{
    const field=fields[key]||{kind:'identifier',label:optional[key],displayWhenFound:true,required:false};
    if(!candidate||field.status==='confirmed'||field.status==='supported')return;
    if(field.candidates?.some(c=>!c.value||c.value.replace(/^[\[|]\s*/,'')!==candidate.value))return;
    next[key]={...field,status:'supported',value:candidate.value,issues:[],candidates:[{...candidate,rawValue:candidate.value}]};
  };
  support('shipper',address(reads,'from'));
  support('consignee',address(reads,'to'));
  for(const key of Object.keys(fieldLabels))support(key,vehicle(reads,key));
  support('externalDocumentNumber',externalNumber(reads));

  // A majority can guide review, but must never decide O/0 or repair a
  // digit. Keep each literal with its original read and exact region.
  const options=new Map();
  for(const {ev,labels} of numbers){
    if(!options.has(ev.quote))options.set(ev.quote,{rawValue:ev.quote,value:ev.quote,evidence:[],labelEvidence:[]});
    const c=options.get(ev.quote);
    if(!c.evidence.some(e=>e.sourceImageId===ev.sourceImageId))c.evidence.push(ev);
    c.labelEvidence.push(...labels);
  }
  const bol=fields.bolNumber;
  if(bol&&bol.status!=='confirmed'&&(options.size>1||bol.status==='missing')){
    for(const c of bol.candidates||[])if(!options.has(c.value))options.set(c.value,c);
    const candidates=[...options.values()].sort((a,b)=>b.evidence.length-a.evidence.length);
    next.bolNumber={...bol,value:null,status:'needs_review',issues:[options.size>1?'conflicting_reads':'layout_needs_review'],candidates};
  }
  const dates=reads.flatMap(r=>r.top.filter(l=>l.box.x<.22&&l.box.y<r.from.box.y&&strong(l)&&/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2}$/.test(l.text)).map(l=>r.ref(l)));
  if(fields.documentDate?.status==='missing'&&distinct(dates)>=2&&dates.every(d=>d.quote===dates[0].quote)){
    const issue='short_date_requires_review';
    next.documentDate={...fields.documentDate,status:'needs_review',value:null,issues:[issue],candidates:[{value:null,rawValue:dates[0].quote,evidence:dates,issue}]};
  }
  return next;
}

export function orderBolDeliveryNote(page){
  const reads=orderReads(page);
  if(distinct(numberedRows(reads).map(n=>n.ev))<2)return null;
  const evidence=[];
  for(const r of reads){
    const area=r.lines.filter(l=>l.box.x>.52&&l.box.y>.44&&l.box.y<.78);
    if(area.some(l=>/\b(?:unsigned|refused|not received|scheduled|pickup only)\b/i.test(l.text)))return null;
    const received=area.find(l=>/^Received by\s*:?$/i.test(l.text)&&l.confidence>=.7);
    const time=received&&area.find(l=>/\bTi(?:me)?\b/i.test(l.text)&&l.box.y<received.box.y&&received.box.y-l.box.y<.06);
    const mark=received&&area.find(l=>l.box.x>received.box.x&&l.box.y>received.box.y&&l.box.y-received.box.y<.026&&l.confidence<.65&&/^[\p{L}]{2,}$/u.test(l.text));
    if(time&&mark)evidence.push(r.ref(received),r.ref(time),r.ref(mark));
  }
  return evidence.length?{reason:'receiver_area',evidence}:null;
}
