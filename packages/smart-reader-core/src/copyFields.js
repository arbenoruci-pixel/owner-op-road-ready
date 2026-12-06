import {bolCopy} from './bolCopy.js';

// The reference belongs to the shipper. It is never a BOL number, broker
// load number or another page's identifier, even for one shared load.
export function withCopyFields(fields,pages) {
  if(pages.length!==1)return fields;
  const copy=bolCopy(pages[0]);
  if(!copy)return fields;
  const next={...fields};
  for(const [source,key,label,kind] of [
    ['shipperNumber','shipperNumber','Shipper number','identifier'],
    ['destination','printedDestination','Printed destination','party'],
    ['shipDate','documentDate'],['shipper','shipper'],['poNumber','poNumber'],
    ['weight','weight'],['totalUnits','totalUnits']
  ]){
    const value=copy[source],evidence=copy.evidence[source];
    if(!value||!evidence?.length)continue;
    const field=fields[key]||{label,kind,required:false,displayWhenFound:true};
    if(field.status==='confirmed'||field.status==='supported')continue;
    // Do not override a different printed value. The column heading
    // "(ORIGIN)" and fragments of the carriage terms are not party names.
    if(field.candidates?.some(c=>c.value&&c.value!==value&&
       !(key==='shipper'&&/^(?:\(ORIGIN\)|per and accepted for himself)/i.test(c.value))))continue;
    next[key]={...field,value,status:'supported',issues:[],candidates:[{value,rawValue:evidence[0].quote,evidence}]};
  }
  return next;
}
