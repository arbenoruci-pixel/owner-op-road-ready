import {validDay,dayShift,ucrReceiptYear} from './complianceCore.js';
export const PART_BUDGET=48*1024*1024;
export function auditRange(start,end,today){return validDay(start)&&validDay(end)&&validDay(today)&&start<=end&&end<=today&&end<=dayShift(start,365);}
export function dateRelation(dates,start,end){
 const actual=dates.filter(validDay).sort();
 if(!actual.length)return 'unconfirmed';
 if(actual[0]>end||actual[actual.length-1]<start)return 'outside';
 return 'overlap';
}
const safe=s=>String(s||'original').replace(/[^a-zA-Z0-9_.-]/g,'_').replace(/^\.+/,'').slice(0,120)||'original';
export function planPacket(inputs,budget=PART_BUDGET){
 if(!Number.isSafeInteger(budget)||budget<1)throw Error('Invalid archive limit.');
 const unique=new Map();
 for(const item of inputs){
  if(!item?.id||!item.source||!item.file_name||!Number.isSafeInteger(item.byte_size)||item.byte_size<1||!/^[a-f0-9]{64}$/i.test(item.sha256||''))throw Error('An original lacks reliable metadata. Check its source before exporting.');
  const k=item.source+':'+item.id;
  const prior=unique.get(k);
  if(prior){if(prior.sha256!==item.sha256||prior.byte_size!==item.byte_size||prior.file_name!==item.file_name)throw Error('Conflicting metadata for one original. Refresh source records.');prior.categories=[...new Set([...prior.categories,...item.categories])];prior.references=[...new Set([...prior.references,...(item.references||[])])];if(item.date_scope==='unconfirmed')prior.date_scope='unconfirmed';continue;}
  unique.set(k,{...item,categories:[...item.categories],references:[...(item.references||[])]});
 }
 const parts=[],manifest=[],oversize=[];
 let part={number:1,bytes:0,files:[]};
 for(const item of unique.values()){
  const path='originals/'+safe(item.source)+'/'+safe(item.id)+'/'+safe(item.file_name);
  let number=null;
  if(item.byte_size>budget){oversize.push({...item,path});}
  else{
   if(part.bytes+item.byte_size>budget){parts.push(part);part={number:part.number+1,bytes:0,files:[]};}
   number=part.number;part.files.push({...item,path});part.bytes+=item.byte_size;
  }
  manifest.push({source:item.source,id:item.id,file_name:item.file_name,path,sha256:item.sha256,byte_size:item.byte_size,categories:item.categories,references:item.references,date_scope:item.date_scope,part:number});
 }
 if(part.files.length||!parts.length)parts.push(part);
 return {parts,manifest,oversize};
}

export function ucrReceiptRelation(row,operatorId,start,end){
 const year=ucrReceiptYear(row,operatorId);
 if(!year)return null;
 const coverage=year+'-01-01'<=end&&year+'-12-31'>=start;
 const issued=validDay(row.issued_on)&&row.issued_on>=start&&row.issued_on<=end;
 if(coverage||issued)return row.expires_on===year+'-12-31'&&validDay(row.issued_on)?'registration_reference':'unconfirmed';
 return 'outside';
}
