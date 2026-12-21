import {readDocument} from './engine.js';

// A template contains only an allowlisted form/field and the approximate
// positions of three landmarks. It never contains an example shipment.
const titles={
  bol:/^(?:STRAIGHT )?BILL OF LADING\b/i,
  pod:/^(?:PROOF OF DELIVERY|POD|CUSTOMER DELIVERY COPY|(?:STRAIGHT )?BILL OF LADING)\b/i,
  rate_confirmation:/^(?:CARRIER )?(?:RATE|LOAD) CONFIRMATION\b/i,
};
const labels={
  bolNumber:/^(?:BOL|B\/L|BILL OF LADING)$/i,
  poNumber:/^(?:CUSTOMER )?(?:P\.?\s*O\.?|PURCHASE ORDER)$/i,
  trailerNumber:/^TRAILER$/i,
  sealNumber:/^SEAL$/i,
  loadNumber:/^LOAD$/i,
};
const point=line=>[Math.round(line.box.x*50),Math.round(line.box.y*50)];
const localRead=read=>['existing-phone-ocr','pdf-text-layer'].includes(read.source)&&read.sourceImageId&&!/detail|crop|retry/i.test(read.id);
const clear=(line,read)=>line.box&&line.box.height<=.055&&
  (line.confidence>=.8||read.source==='pdf-text-layer'&&line.confidence==null);
const asArray=value=>Array.isArray(value)?value:[];
const matches=(a,b)=>a.kind===b.kind&&a.field===b.field&&a.positions.every((n,i)=>Math.abs(n-b.positions[i])<=1);

// Rebuild the allowlist on every read, including corrupt or old browser data.
export function mergeFreightLayouts(stored,incoming){
  const clean=[];
  for(const item of [...asArray(stored).slice(-32),...asArray(incoming).slice(-32)]){
    const {kind,field,positions}=item||{};
    if(typeof kind!=='string'||typeof field!=='string'||!Object.hasOwn(titles,kind)||!Object.hasOwn(labels,field)
      ||!Array.isArray(positions)||positions.length!==6||![...positions].every(n=>Number.isInteger(n)&&n>=0&&n<=50))continue;
    const existing=clean.findIndex(t=>matches(t,item));
    if(existing!==-1)clean.splice(existing,1);
    clean.push({kind,field,positions:[...positions]});
  }
  return clean.slice(-32);
}

// Require one unambiguous cell immediately below a printed header. Never
// combine coordinates from different phone images or from a retry crop.
function cells(result,group,field){
  const found=[];
  for(const page of result.pages)for(const read of page.observations){
    if(!localRead(read))continue;
    const title=read.lines.find(l=>clear(l,read)&&l.box.y<.25&&titles[group.kind].test(l.text.trim()));
    if(!title)continue;
    const headers=read.lines.filter(l=>l!==title&&l.box&&labels[field].test(l.text.trim().replace(/\s*(?:NO\.?|NUMBER|ID|#|:)\s*[:#]*$/i,'').trim()));
    if(headers.length>1)return [];
    if(!headers.length||!clear(headers[0],read))continue;
    const label=headers[0],a=label.box;
    const below=read.lines.filter(l=>{
      const b=l.box;
      return b&&b.y>=a.y+a.height-.002&&b.y<=a.y+a.height+.02
        &&b.x>=a.x-.015&&b.x<=a.x+Math.min(a.width,.08)&&l.text.trim();
    });
    if(below.length>1)return [];
    const line=below[0],value=line?.text.trim();
    if(!line||value.length>24||!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/i.test(value)
      ||(value.match(/\d/g)||[]).length<4&&!(field==='trailerNumber'&&/^\d{3}$/.test(value)))continue;
    found.push({page,read,line,value,template:{kind:group.kind,field,positions:[...point(title),...point(label),...point(line)]}});
  }
  if(new Set(found.map(cell=>cell.value)).size!==1)return [];
  const value=found[0].value;
  if(group.fields[field].candidates?.some(c=>c.value!==value)||group.checks?.some(c=>c.status==='needs_review'&&c.fields?.includes(field)))return [];
  return found.filter(cell=>clear(cell.line,cell.read));
}

function singleForm(result){
  const group=result?.documents?.[0];
  return group&&result.documents.length===1&&Object.hasOwn(titles,group.kind)&&!group.boundaryReview
    &&['supported','confirmed'].includes(group.identityStatus)&&result.pages?.length>0&&result.pages.length===result.pageCount
    &&group.pageIds?.length===result.pages.length&&result.pages.every(page=>group.pageIds.includes(page.id))&&!result.pageIdentities?.some(p=>p.status==='conflicting')?group:null;
}
export function learnFreightLayout(result){
  const group=singleForm(result);
  if(!group)return [];
  const templates=[];
  for(const field of Object.keys(labels)){
    const f=group.fields[field],c=f?.correction;
    if(f?.status!=='confirmed'||c?.origin!=='human'||c.confirmed!==true||c.documentId!==result.documentId
      ||c.groupId!==group.id||c.field!==field||c.value!==f.value)continue;
    const source=c.evidence||c.sourcePage;
    const match=cells(result,group,field).find(({page,read,line,value})=>value===c.value&&source?.pageId===page.id&&(
      c.evidence?source.sourceImageId===read.sourceImageId&&source.observationId===read.id&&source.lineId===line.id
        &&source.quote===value&&line.text.slice(source.start,source.end)===value
      :source.sourceImageId===result.documentId+':'+page.id+':original'&&page.observations.some(o=>o.sourceImageId===source.sourceImageId&&o.source==='source-image')
    ));
    if(match)templates.push(match.template);
  }
  return templates;
}

// Each original is one vote, regardless of the number of pages or OCR passes.
// The caller must match two independent originals before retaining a template.
export function candidateFreightLayouts(pages,kind){
  if(!['bol','pod'].includes(kind)||!Array.isArray(pages)||!pages.length)return [];
  let result;
  try{
    result=readDocument({documentId:'original',pages:pages.map(page=>({...page,observations:page.observations.filter(localRead)}))});
  }catch{return [];}
  const group=singleForm(result);
  if(group?.kind!==kind||group.deliveryReview||result.pageIdentities.some(p=>p.kind!==kind||p.status!=='supported')
    ||group.fields.bolNumber?.issues?.includes('conflicting_reads'))return [];
  const candidates=[];
  for(const field of Object.keys(labels)){
    if(!group.fields[field])continue;
    const readings=cells(result,group,field);
    if(readings.length&&readings.every(c=>matches(c.template,readings[0].template)))candidates.push(readings[0].template);
  }
  return mergeFreightLayouts([],candidates);
}

// Hints are ephemeral. Only the current page supplies a value; callers must
// display it for review, never merge it into evidence or the filing payload.
export function freightLayoutHints(result,templates){
  const group=singleForm(result);
  if(!group)return [];
  const saved=mergeFreightLayouts(templates).filter(t=>t.kind===group.kind),hints=[];
  for(const field of new Set(saved.map(t=>t.field))){
    const f=group.fields[field];
    if(!f||f.value!=null||f.correction||!['missing','needs_review'].includes(f.status))continue;
    const match=cells(result,group,field).find(cell=>saved.some(t=>matches(t,cell.template)));
    if(match)hints.push({field,value:match.value,pageId:match.page.id,pageNumber:match.page.number});
  }
  return hints;
}
