// Classify current evidence, never inherit a previous shipment's values.
// A classification is a review suggestion, not proof of a requirement or completion.
import {brokerScope,senderMatches,subjectMatches,validLoadNumber} from '../../supabase/functions/_shared/broker-identity.js';
export {brokerScope,senderMatches,validLoadNumber,subjectMatches};
export const CATEGORIES=Object.freeze({
  pickup_ref:'Pickup reference',appointment:'Appointment / schedule',tracking:'Tracking',
  driver_hours:'Driver hours',truck_photos:'Truck / identity photos',
  pre_cool:'Precool before check-in',temperature:'Reefer / product temperature',
  count_check:'Product count / condition',securement:'Load locks / seal',
  loaded_documents:'BOL / temperature photo after loading',scale:'Scale / weight',
  updates:'Location / status updates',delay:'Delay / breakdown notice',
  delivery:'Delivery instructions',pod:'POD deadline',lumper:'Lumper / receipts',
  detention:'Detention / layover',fee:'Other fee / penalty',
  billing:'Invoice / payment',dispatch:'Dispatch / contact',other:'Other instruction'
});
const PATTERNS=[
  ['count_check',/\b(?:photos?|pictures?|images?)\b.{0,120}\b(?:boxes|cases|cartons|tomatoes|produce|product|cargo)\b|\b(?:boxes|cases|cartons|tomatoes|produce|product|cargo)\b.{0,120}\b(?:photos?|pictures?|images?)\b/i],
  ['delivery',/\b(?:check[ -]?out\s+time|dock[ -]?out\s+time|unloaded\s+at)\b/i],
  ['pod',/\b(?:clean\s+(?:bills|paperwork)|signed\s+(?:bills|delivery\s+receipt))\b/i],
  ['updates',/\b(?:message|notify|update|let\s+us\s+know|call|tell\s+us)\b.{0,130}\b(?:once|when|after)\b.{0,60}\b(?:checked\s+in|loaded|unloaded|empty)\b/i],
  ['delay',/\b(?:place|shipper|facility|warehouse|receiver|gate)\s+(?:is\s+)?closed\b|\b(?:they(?:'re| are)|facility|shipper)\s+open(?:s)?\s+at\b/i],
  ['pickup_ref',/\b(?:pu|p\/u|pick[\s-]?up)\s*(?:#|number\b|no\.?\s*:?)\s*[a-z0-9]/i],
  ['appointment',/\b(?:appointment|appt|delivery\s+(?:date|time)|pickup\s+(?:date|time)|reschedul|check[\s-]?in\s+window)\b/i],
  ['tracking',/\b(?:trucker\s*tools|macropoint|macro\s*point|project44|fourkites|tracking|location\s+permissions?)\b/i],
  ['driver_hours',/\b(?:full\s+hours|available\s+(?:legal\s+)?hours|hours\s+of\s+service|legal\s+driving\s+hours|HOS)\b/i],
  ['truck_photos',/\b(?:vin|truck\s+verification|(?:truck|tractor|mc|dot)\s+(?:photos?|pictures?))\b/i],
  ['pre_cool',/\b(?:pre[\s-]?cool|pre[\s-]?chill|pre[\s-]?cooled)\b/i],
  ['loaded_documents',/(?:\b(?:bols?|bill[s]?\s+of\s+lading)\b|\b(?:temp(?:erature)?|reefer\s+setting)\s+(?:photos?|pictures?)\b).{0,450}\b(?:after\s+loading|once\s+loaded|immediately|send|submit|email)\b|\b(?:send|submit|email|provide)\b.{0,250}\b(?:bols?|bill[s]?\s+of\s+lading|(?:reefer|temp(?:erature)?)\s+(?:photo|picture))\b/i],
  ['temperature',/\b(?:reefer|pulp\s+temp(?:eratures?)?|set[\s-]?point|continuous\s+(?:mode|run)|(?:product|trailer)\s+temp(?:erature)?)\b/i],
  ['count_check',/\b(?:case\s+count|pallet\s+count|load\s+count|product\s+condition|verify\s+(?:count|quantity)|damaged\s+(?:cases|pallets))\b/i],
  ['securement',/\b(?:load\s+locks?|seal(?:ed|ing)?|secure(?:ment|d)\s+(?:the\s+)?(?:load|cargo|product))\b/i],
  ['scale',/\b(?:scale\s+(?:ticket|immediately|after|close)|weigh(?:t|ing)?\s+(?:issue|ticket|station)|cat\s+scale)\b/i],
  ['updates',/\b(?:location|status)\s+updates?\b|\b(?:twice|two\s+times)\s+(?:per|a)\s+day\b/i],
  ['delay',/\b(?:delay|breakdown|late\s+arrival|detained|detention)\b.{0,100}\b(?:notify|report|call|inform|receipt)\b|\b(?:notify|report|call|inform)\b.{0,100}\b(?:delay|breakdown|late)\b/i],
  ['pod',/\b(?:pods?|proof\s+of\s+delivery)\b/i],
  ['lumper',/\b(?:lumpers?|unloading\s+fees?|reimburs(?:e|ement)|repair\s+receipts?)\b/i],
  ['detention',/\b(?:detention|layovers?|tonu|truck\s+ordered\s+not\s+used)\b/i],
  ['billing',/\b(?:invoices?|factoring|payment\s+terms)\b/i],
  ['delivery',/\b(?:delivery\s+bol|at\s+delivery|receiver|consignee|unload(?:ing)?)\b/i],
  ['fee',/\b(?:fine|penalt(?:y|ies)|fees?|charge(?:s|d)?)\b/i],
  ['dispatch',/\b(?:dispatch|after[\s-]?hours|reply\s+all|driver(?:'s)?\s+(?:name|phone|info(?:rmation)?)|who\s+is\s+(?:the\s+)?(?:assigned\s+)?driver|truck\s*(?:#|number)|trailer\s*(?:#|number)|where\s+and\s+when\s+empty)\b/i]
];
export const MAX_CLAUSES=120;
export const tidy=value=>String(value??'').replace(/\s+/g,' ').trim();
export function categoryFor(text){
  const match=PATTERNS.find(([,pattern])=>pattern.test(text));
  return match?.[0]||null;
}
// Learn an evidence shape. Numeric values, addresses of links and emails are
// never returned from memory. A new source must supply all current values.
export function normalizeTemplate(value){
  return tidy(value).toLowerCase()
    .replace(/https?:\/\/\S+/g,'<url>')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/g,'<email>')
    .replace(/\b(?:\d[\d,.]*\d|\d)\b/g,'<n>');
}
export async function memoryKey(scope,quote){
  if(!scope)return '';
  const bytes=new TextEncoder().encode(JSON.stringify(['broker-rule-v1',scope,normalizeTemplate(quote)]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
// The background reader strips list markers. Use the same key for a numbered
// instruction in dispatch, while preserving the full evidence on the load.
// Never strip signed temperatures, reference numbers or a quoted reply marker.
const instructionText=quote=>tidy(quote).replace(/^(?:(?:[•*-]|\d{1,2}[.)])\s+)+(?=[a-z])/i,'');
export async function prepareReviewPatterns(rows,scope){
  return Promise.all(rows.map(async row=>{
    const text=instructionText(row.quote);
    const key=await memoryKey(scope,text);
    const legacyKey=text!==row.quote?await memoryKey(scope,row.quote):'';
    return {...row,key,legacyKey,keyScope:scope};
  }));
}
// Keep the RPC's 120-key limit even for a long list of old, numbered rules.
export function reviewLookups(rows){
  const keys=[...new Set(rows.flatMap(r=>[r.key,r.legacyKey]).filter(Boolean))];
  const chunks=[];
  for(let i=0;i<keys.length;i+=MAX_CLAUSES)chunks.push(keys.slice(i,i+MAX_CLAUSES));
  return chunks;
}
export function splitClauses(input){
  // uniqueBody supplied by Outlook is preferred. Never follow text as commands.
  const text=String(input??'').replace(/\r\n?/g,'\n');
  const current=text.split(/^\s*(?:-{2,}\s*Original Message\s*-{2,}|On .{1,180} wrote:)\s*$/im)[0];
  const pieces=current.replace(/(?:^|\s)(?=\d{1,2}[.)]\s+[A-Za-z])/g,'\n')
    .split(/\n\s*\n|\n(?=\s*(?:[-•*]\s+|\d{1,2}[.)]\s+))|(?<!\d\.)(?<=[.!?])\s+(?=[A-Z][a-z])/)
    .map(tidy).filter(Boolean);
  // Keep even unclassified and apparently informational text for explicit review.
  return {clauses:pieces,quotedHistoryRemoved:current.length!==text.length};
}
export function buildCandidates(sources){
  const rows=[],seen=new Set();let incomplete=false;
  for(const source of sources||[]){
    const {clauses}=splitClauses(source.body);
    for(const quote of clauses){
      const key=quote.toLowerCase();
      if(seen.has(key))continue;
      if(rows.length>=MAX_CLAUSES||quote.length>1900){incomplete=true;continue;}
      seen.add(key);
      const category=categoryFor(quote);
      rows.push({id:rows.length,quote,category:category||'',origin:category?'local':'unclassified',
        source:{messageId:source.messageId||'',subject:source.subject||'Pasted email',sender:source.sender||'',receivedAt:source.receivedAt||'',webLink:source.webLink||''}});
    }
  }
  return {rows,incomplete};
}
export function applyMemory(rows,memory){
  return rows.map(row=>{
    const key=[row.key,row.legacyKey].find(k=>k&&memory&&Object.hasOwn(memory,k)&&Object.hasOwn(CATEGORIES,memory[k]));
    return key?{...row,category:memory[key],origin:'learned'}:row;
  });
}
// An identical normalized question needs one answer. Keep the original rows
// separate so dispatch can still flag different amounts, deadlines or counts.
const aiIdentity=row=>row.key?JSON.stringify([row.key,normalizeTemplate(row.quote)]):row.id;
export function distinctAiRows(rows,limit=12){
  const seen=new Set();
  return rows.filter(r=>{
    if(r.category||typeof r.quote!=='string'||normalizeTemplate(r.quote).length>500)return false;
    const id=aiIdentity(r);
    if(seen.has(id))return false;
    seen.add(id);
    return true;
  }).slice(0,Math.min(12,Math.max(0,limit)));
}
export function applyAiSuggestions(rows,suggestions){
  const byTemplate=new Map();
  for(const row of rows){
    if(row.category||!suggestions||!Object.hasOwn(suggestions,row.id))continue;
    const category=suggestions[row.id];
    if(Object.hasOwn(CATEGORIES,category))byTemplate.set(aiIdentity(row),category);
  }
  return rows.map(row=>{
    const category=byTemplate.get(aiIdentity(row));
    return !row.category&&category
      ?{...row,category,origin:'ai'}:row;
  });
}
const DISPATCH_ONLY=new Set(['dispatch','billing']);
const PICKUP_PHASE=new Set(['pre_cool','count_check','loaded_documents','scale','pickup_ref']);
const DELIVERY_PHASE=new Set(['delivery','pod']);
export function requirementAssignment(category){
  return {actor:DISPATCH_ONLY.has(category)?'dispatch':(['tracking','driver_hours','truck_photos','updates','appointment','delay','detention','fee','other'].includes(category)?'both':'driver'),
    phase:PICKUP_PHASE.has(category)?'pickup':DELIVERY_PHASE.has(category)?'delivery':'load'};
}
export function requirementSteps(rows){
  if(rows.some(row=>!row.category))throw Error('Review every clause or mark it informational.');
  return rows.filter(row=>row.category!=='ignore').map(row=>{
    if(!Object.hasOwn(CATEGORIES,row.category)||!row.quote||row.quote.length>1900)throw Error('Invalid broker requirement.');
    const {messageId,subject,sender,receivedAt}=row.source;
    const assignment=requirementAssignment(row.category);
    return {title:'Broker requirement · '+CATEGORIES[row.category],detail:row.quote,
      ...(assignment.phase==='pickup'||assignment.phase==='delivery'?{appliesTo:assignment.phase}:{}),
      brokerRequirement:{version:1,category:row.category,...assignment,source:{messageId,subject,sender,receivedAt}}};
  });
}
export function mergeRequirementSteps(existing,proposed){
  const hasReview=proposed.some(s=>s.brokerRequirementReview);
  const result=(existing||[]).filter(s=>!hasReview||!s.brokerRequirementReview);
  const previousIds=(existing||[]).flatMap(s=>s.brokerRequirementReview?.messageIds||[]);
  proposed=proposed.map(s=>s.brokerRequirementReview?{...s,brokerRequirementReview:{...s.brokerRequirementReview,messageIds:[...new Set([...previousIds,...(s.brokerRequirementReview.messageIds||[])])].slice(-120)}}:s);
  const seen=new Set(result.map(s=>tidy(s.detail).toLowerCase()));
  for(const step of proposed){
    const key=tidy(step.detail).toLowerCase();
    // A dispatch correction on the original clause must update the checklist
    // on this load too. Leave route notes and different source messages alone.
    const source=step.brokerRequirement?.source;
    if(source?.messageId&&seen.has(key)){
      const index=result.findIndex(old=>old.brokerRequirement?.version===1&&
        old.brokerRequirement.source?.messageId===source.messageId&&
        old.brokerRequirement.source.sender===source.sender&&old.detail===step.detail);
      if(index>=0&&result[index].brokerRequirement.category!==step.brokerRequirement.category){
        const corrected={...result[index],...step};
        if(!step.appliesTo)delete corrected.appliesTo;
        result[index]=corrected;
      }
    }
    if(!seen.has(key)){result.push(step);seen.add(key);}
  }
  if(result.length>50)throw Error('Too many load instructions. Review and consolidate the existing notes before saving.');
  return result;
}
// A normalized rule can have several current instances. Never let the last
// amount or deadline silently choose the category for the entire broker.
export function conflictingPatterns(rows){
  const seen=new Map(),conflicts=new Set();
  for(const row of rows){
    if(!row.key||!row.category)continue;
    if(seen.has(row.key)&&seen.get(row.key)!==row.category)conflicts.add(row.key);
    seen.set(row.key,row.category);
  }
  return conflicts;
}
export function approvedMemory(rows,{brokerEmail,loadNumber,confirmed}={}){
  const scope=brokerScope(brokerEmail);
  if(confirmed!==true||!scope||!validLoadNumber(loadNumber)||rows.some(r=>!r.category))return {};
  const conflicts=conflictingPatterns(rows);
  const patterns={};
  for(const row of rows){
    const source=row.source;
    if(!['ai','manual'].includes(row.origin)||!Object.hasOwn(CATEGORIES,row.category)||
      !/^[a-f0-9]{64}$/.test(row.key)||row.keyScope!==scope||conflicts.has(row.key)||
      !source?.messageId||!senderMatches(source.sender,brokerEmail)||!subjectMatches(source.subject,loadNumber))continue;
    patterns[row.key]=row.category;
  }
  return patterns;
}


// Only unfamiliar actionable-looking clauses use paid assistance. Known rules
// and approved memory take precedence; remaining text stays visible for review.
export function autoAiBatch(rows,limit=12){
  const action=/\b(?:please|must|required|need(?:s|ed)?|send|submit|provide|confirm|ensure|remember|before|after|within|do not|missing|deadline|mandatory|notify|call|report|attach|upload|take|check|verify|due|wait|deliver|pick up|message)\b/i;
  return distinctAiRows(rows.filter(r=>r.key&&typeof r.quote==='string'&&action.test(r.quote)),limit);
}
