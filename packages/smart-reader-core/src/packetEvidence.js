import {describeReaderDocument} from './documentDescription.js';

const normalize=text=>text?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()||'';
const pageCounter=/(?:^|[|·]\s*|\s{2,})page\s+(\d{1,3})\s*(?:of|\/)\s*(\d{1,3})\s*$/i;
const printedReference=/^\s*(estimate|quotation|quote|proposal|report|permit|notice|order|application|certificate|policy|agreement|invoice|receipt)\s*(?:number\b|no\b\.?|id\b|#)\s*[:#]?\s*([\p{L}\p{N}][\p{L}\p{N}./_-]{0,55})\s*$/iu;
const partialSource=/(?:^|[-_: ])(?:barcode|detail|crop|region|filename|metadata|model|ai)(?:$|[-_: ])/i;

export function packetPageEvidence(page) {
  const description=describeReaderDocument([page]), counts=new Set(), refs=new Map();
  let weakCount=false;
  for(const obs of page.observations) {
    if(partialSource.test(obs.id)||partialSource.test(obs.source))continue;
    for(const line of obs.lines){
      const strong=line.confidence==null||line.confidence>=.8;
      const counter=pageCounter.exec(line.text);
      if(counter){
        const current=Number(counter[1]),total=Number(counter[2]);
        if(current>0&&current<=total&&total<=200&&strong)counts.add(current+'/'+total);
        else weakCount=true;
      }
      const ref=printedReference.exec(line.text);
      if(!ref)continue;
      const label=normalize(ref[1]);
      if(!refs.has(label))refs.set(label,new Set());
      // A weak or inconsistent identifier cannot prove a relationship.
      refs.get(label).add(strong?ref[2].toUpperCase():null);
    }
  }
  const [current,total]=counts.size===1&&!weakCount?[...counts][0].split('/').map(Number):[];
  const title=description.titleEvidence?.recognizerConfidence==null||description.titleEvidence.recognizerConfidence>=.8
    ?normalize(description.title):'';
  return {title,issuer:normalize(description.issuer),readable:description.legibility==='readable',
    refs,current,total,ambiguousCounter:weakCount||counts.size>1};
}

// A printed page reset/end prevents two copies sharing a reference from
// silently becoming one. Two consecutive counters alone only propose a join.
export function packetEdge(first,last,next,priorKind,kind) {
  const missing={block:false,join:false,review:false};
  if(!last||!next)return missing;
  const reset=next.current===1||last.current!=null&&last.current===last.total;
  const outOfSequence=last.current&&next.current&&(next.total!==last.total||next.current!==last.current+1);
  if(reset||outOfSequence)return {...missing,block:true};
  if(priorKind!=='unknown'||kind!=='unknown')return missing;
  const differentTitles=first.title&&next.title&&first.title!==next.title;
  const differentIssuer=first.issuer&&next.issuer&&first.issuer!==next.issuer;
  if(differentTitles||differentIssuer||last.ambiguousCounter||next.ambiguousCounter)return {...missing,block:true};
  let sharedReference=false;
  for(const [label,before] of first.refs){
    const after=next.refs.get(label);
    if(!after||!first.title.split(' ').includes(label))continue;
    if(before.size!==1||after.size!==1||before.has(null)||after.has(null)||![...before].every(id=>after.has(id)))return {...missing,block:true};
    sharedReference=true;
  }
  const repeatedTitle=first.title&&first.title===next.title;
  const numbered=last.current&&next.current===last.current+1&&next.total===last.total;
  // A second copy can repeat both the printed title and its identifier.
  // Without sequential counters, require the second page's own continuation
  // number and an explicit matching document reference.
  if(!first.title||!next.readable||!numbered&&!(sharedReference&&next.current>1))return missing;
  return {block:false,join:true,review:!sharedReference&&!repeatedTitle};
}

export function sourcePageScope(pages) {
  const sourcePageNumbers=pages.map(page=>page.number);
  const contiguous=sourcePageNumbers.every((number,i)=>number===sourcePageNumbers[0]+i);
  return {sourcePageNumbers,sourcePageRange:contiguous?{start:sourcePageNumbers[0],end:sourcePageNumbers.at(-1)}:null};
}
