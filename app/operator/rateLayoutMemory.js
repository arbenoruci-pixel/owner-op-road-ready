import {parseCompanyRatePages} from './companyRateReader.js';
import {bestBayRate} from './bestBayRate.js';
// A learned rule remembers a printed field's location, never its old value.
// The transient index stays in the import dialog. Only key and rules may be saved.
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';
import {rateHeading} from '../../packages/smart-reader-core/src/rateVocabulary.js';
import {parseScotlynnRate} from './scotlynnRateLayout.js';
import {parseTqlRate} from './tqlRateLayout.js';
import {parseEchoRate} from './echoRateLayout.js';

const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
const canonical=v=>clean(v).toLowerCase();
const unique=items=>[...new Set(items)];
const blockedMail=/(?:billing|accounting|payable|invoice|quickpay|paystatus|claims|noreply|do-not-reply|^ap@)/i;
const foreign=/[€£¥]|\b(?:CAD|EUR|GBP|MXN|AUD|CHF)\b|(?:CA|C)\$/i;
const number=/^[\w./-]*\d[\w./-]*$/;
const labelText=s=>canonical(s).replace(/[.:#]+$/,'').replace(/[-/]+/g,' ').replace(/\s+/g,' ').trim();
const pos=box=>box?[Math.round(box.x*20),Math.round(box.y*20)]:null;

async function digest(value){
  const data=new TextEncoder().encode(JSON.stringify(value));
  const bytes=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',data));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}

// Only labels specific to a freight field qualify. In particular a PO, generic
// reference, stop number, fee or unit rate can never become the load ID or pay.
function fieldFor(label){
  if(/^(?:freight |booking )?broker(?:age)?(?: name| company| legal name| of record)?$/.test(label))return 'broker';
  const contact=label.match(/^(?:broker|dispatch(?:er)?|operations|booking|load contact)(?: contact)? (e ?mail(?: address)?|phone(?: number)?|telephone|tel)$/);
  if(contact)return /^e/.test(contact[1])?'brokerEmail':'brokerPhone';
  if(/^(?:broker |your )?(?:load|order|shipment|dispatch|trip|tender|movement|job|transport)(?: (?:number|num|no|id|identifier|code|reference|ref))?$/.test(label))return 'loadNumber';
  if(/^(?:(?:(?:total|agreed|all in|confirmed|flat|contracted) )*(?:carrier|truck) (?:total )?(?:pay|payment|rate|compensation|amount|payout)|total (?:pay|due|amount due) to carrier|all in rate|agreed freight rate|total load pay)$/.test(label))return 'gross';
  const side=label.match(/^(pick ?up|pu|origin|shipper|ship from|load at|delivery|del|drop off|receiver|consignee|destination|ship to|unload at)(?: (.+))?$/);
  if(!side){
    // A broker can use a custom label such as "Haul key". It may be learned
    // only from a verified ID, never from an ambiguous stop or payment field.
    const unsafe=/\b(?:p\.?\s*o|p\.?\s*u|purchas\w*|pick\w*|shipper|receiver|consignee|del\w*|bol|b\.?l|bill\w*|stop|release|driver|tractor|trailer|unit|dock|carrier|vehicle|truck|customer|account|phone|fax|zip|date|invoice|pay\w*|rate|fee|seal|product|item|case|tax|weight|amount|total|ref|reference|tracking|vendor|location|confirmation|appointment|appt|facility|site|container|commodity)\b/i;
    return /^[a-z]+(?: [a-z]+){0,3} (?:key|id|identifier|code|number|no|ticket|tag)$/.test(label)&&!unsafe.test(label)?'loadNumber':'';
  }
  const pickup=/^(pick ?up|pu|origin|shipper|ship from|load at)$/.test(side[1]),base=pickup?'pickup':'delivery';
  const suffix=side[2]||'';
  if(/^(?:ref(?:erence)?(?: number| no)?|number|no|release(?: number)?|confirmation(?: number)?|code|id)$/.test(suffix))return pickup?'pu':'del';
  if(/^(?:date(?: and time)?|appointment(?: time| window)?|appt(?: time)?|window|time(?: window)?|hours|schedule)$/.test(suffix))return base+'Window';
  if(/^(?:facility(?: name)?|company(?: name)?|name|warehouse|site name)$/.test(suffix))return base+'Place';
  if(/^(?:(?:street |facility |full )?address|location|site)?$/.test(suffix))return base;
  return '';
}

function validated(field,value,verified=false){
  const text=clean(value);
  if(!text||text.length>350||/^(?:unknown|none|tbd|n\/?a|pending|not provided)$/i.test(text))return '';
  if(field==='gross'){
    if(!verified&&!/^(?:USD\s*)?\$?\s*[\d,]+\.\d\d(?:\s*USD)?$/i.test(text))return '';
    try{
      const cents=parseUSDCents(text.replace(/^USD\s*|\s*USD$/gi,'').replace(/^\$\s*/,''));
      return cents>0?Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0'):'';
    }catch{return '';}
  }
  if(field==='loadNumber')
    return text.length<=120&&number.test(text)&&!/^\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}$/.test(text)?text:'';
  if(field==='pu'||field==='del'){
    const refs=text.split(/,\s*/);
    return text.length<=200&&refs.length<=8&&refs.every(ref=>number.test(ref)&&!/^\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}$/.test(ref))?text:'';
  }
  if(field==='brokerEmail')return /^[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}$/i.test(text)&&!blockedMail.test(text)?text.toLowerCase():'';
  if(field==='brokerPhone')return /^(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?:\s*(?:x|ext\.?)\s*\d+)?$/i.test(text)?text:'';
  if(field.endsWith('Window'))return text.length<=150&&/\d/.test(text)&&!/[\$@]|\b(?:penalty|fee|deduct|per mile)\b/i.test(text)?text:'';
  if(field==='pickup'||field==='delivery')return /^\d+[A-Z-]*\s+.+\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/i.test(text)?text:'';
  return isDocumentParty(text)&&!/[<>:@$]|^\d+\s/.test(text)?text:'';
}

function rightOf(cell,lines){
  const a=cell.box;
  if(!a)return null;
  const hits=lines.filter(other=>{
    const b=other.box;
    return b&&other!==cell&&b.x>=a.x+a.width-.003&&b.x-a.x-a.width<.3&&
      Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>=.6*Math.min(a.height,b.height);
  });
  return hits.length===1&&!/[:#]$/.test(hits[0].text)?hits[0]:null;
}

function cellsFor(observation,page){
  const lines=observation.lines,found=[];
  const trusted=line=>observation.source==='pdf-text-layer'||line?.confidence>=.88;
  for(const [i,cell] of lines.entries()){
    const text=clean(cell.text);
    const pair=text.match(/^([a-z][a-z. #/-]{0,54}?)\s*(?:[:=]|\s[-–]\s)\s*(.*)$/i)||text.match(/^([a-z][a-z. /-]{0,54}?)\s*#\s*(.*)$/i);
    const label=labelText(pair?.[1]||text);
    let field=fieldFor(label);
    if(!field)continue;
    const target=pair?.[2]?cell:rightOf(cell,lines);
    const value=clean(pair?.[2]||target?.text);
    if((field==='pickup'||field==='delivery')&&/(?:pickup|pick up|pu|delivery|del)\s*#/i.test(text))field=field==='pickup'?'pu':'del';
    if(['shipper','consignee','receiver'].includes(label)&&!/^\d/.test(value))field+='Place';
    const where=[page,label,pos(cell.box),target!==cell?pos(target?.box):null];
    const unit=field==='gross'&&/^(?:per\s+|\/\s*)(?:mile|mi|hour|hr|day|pallet|cwt)\b/i.test(clean(lines[i+1]?.text));
    const proposal=target&&trusted(cell)&&trusted(target)&&!unit?validated(field,value):'';
    found.push({where,field,value:proposal});
  }
  return found;
}

// The branded sheet has a printed heading, not a "Broker:" field. Bind the
// template to its reviewed header and its operations column, never to billing.
function brandedCells(readings,scot){
  const found=[];
  for(const {o,page} of readings){
    if(!o.lines.some(l=>/^Operations Contact\b/i.test(l.text))||!o.lines.some(l=>/^Stop Details\b/i.test(l.text)))continue;
    for(const l of o.lines){
      if(o.source!=='pdf-text-layer'&&!(l.confidence>=.88))continue;
      const text=clean(l.text);
      const add=(field,label)=>found.push({field,where:[page,label,pos(l.box)],value:scot[field]});
      if(/^Scotlynn USA Division(?:\s+V[\d.]+)?$/i.test(text))add('broker','broker heading');
      if(canonical(text)===scot.brokerEmail)add('brokerEmail','operations contact');
      if(scot.extraStops.length)continue;
      if(scot.pu&&canonical(text)==='ref: pu '+canonical(scot.pu))add('pu','pickup reference');
      for(const [prefix,field] of [['pu 1','pickupPlace'],['so 2','deliveryPlace']])
        if(scot[field]&&canonical(text)===prefix+' name: '+canonical(scot[field]))add(field,prefix+' name');
    }
  }
  return found;
}

export async function rateLayoutIndex(pages){
  if(!globalThis.crypto?.subtle||!Array.isArray(pages)||!pages.length||pages.length>200)return null;
  const readings=pages.flatMap((p,i)=>(p.observations||[]).map(o=>({o,page:p.number??i+1})));
  if(readings.some(({o})=>!Array.isArray(o.lines)||o.lines.length>1500))return null;
  const lines=readings.flatMap(({o})=>o.lines.map(l=>clean(l.text)));
  const tql=parseTqlRate(pages),echo=parseEchoRate(pages);
  if(tql?.invalidDocument||echo?.invalidDocument)return null;
  const liwmi=lines.some(s=>/^liwmi logistics$/i.test(s))&&lines.some(s=>/^carrier rate and load confirmation$/i.test(s));
  if((!tql&&!echo&&!liwmi&&!lines.some(s=>rateHeading.test(s)||/^(?:carrier )?(?:load (?:and|&) rate confirmation|load tender|rate sheet)$/i.test(s)))||
     lines.some(s=>/^(?:(?:freight |tax )?invoice(?:$|\s*(?:no\b|#))|(?:straight )?bill of lading$|proof of delivery$|fuel receipt$)/i.test(s)))return null;
  const best=bestBayRate(pages);
  if(best?.invalidDocument)return null;
  const cells=readings.flatMap(({o,page})=>cellsFor(o,page));
  if(liwmi){
    const read=parseCompanyRatePages(pages);
    if(!read.identifiedRate||read.invalidDocument||read.extraStops?.length||!/^liwmi logistics$/i.test(read.broker)||
       !read.loadNumber||!read.gross||!read.pickup||!read.delivery||read.uncertainTotal)return null;
    cells.length=0;
    for(const field of 'broker loadNumber gross brokerEmail brokerPhone pickup delivery pickupPlace deliveryPlace pickupWindow deliveryWindow'.split(' ')){
      const value=validated(field,read[field]);
      if(value)cells.push({field,where:[0,'liwmi-numbered-stops-v1',field],value});
    }
  }
  if(best){
    cells.length=0;
    for(const field of "broker loadNumber gross brokerEmail brokerPhone pickup delivery pickupPlace deliveryPlace pickupWindow deliveryWindow pu del".split(" ")){
      const value=validated(field,best[field]);
      if(value)cells.push({field,where:[1,"best-bay-route-v1",field],value});
    }
  }
  if(tql){
    cells.length=0;
    for(const field of 'broker loadNumber gross brokerEmail brokerPhone pickup delivery pickupPlace deliveryPlace pickupWindow deliveryWindow pu del'.split(' ')){
      const value=validated(field,tql[field]);
      if(value)cells.push({field,where:[0,'tql-matching-po-v1',field],value});
    }
  }
  if(echo){
    cells.length=0;
    for(const field of 'broker loadNumber gross brokerEmail brokerPhone pickup delivery pickupPlace deliveryPlace pickupWindow deliveryWindow pu del'.split(' ')){
      const value=validated(field,echo[field]);
      if(value)cells.push({field,where:[0,'echo-native-stops-v1',field],value});
    }
  }
  if(lines.some(s=>/^Scotlynn USA Division\b/i.test(s))){
    const scot=parseScotlynnRate(pages);
    if(scot?.invalidDocument)return null;
    if(scot)cells.push(...brandedCells(readings,scot));
  }
  if(cells.length>100||new Set(cells.map(c=>c.field)).size<3||!cells.some(c=>['loadNumber','gross'].includes(c.field)))return null;
  const byField=field=>cells.filter(c=>c.field===field);
  const brokers=unique(byField('broker').map(c=>canonical(c.value)));
  const domains=unique(byField('brokerEmail').map(c=>c.value.split('@')[1]).filter(Boolean));
  if(brokers.length>1||domains.length>1||unique(byField('loadNumber').map(c=>canonical(c.value)).filter(Boolean)).length>1)return null;
  if(!brokers[0]&&(!domains[0]||/^(?:gmail|hotmail|outlook|live|yahoo|icloud|aol|protonmail)\./i.test(domains[0])))return null;
  const shape=unique(cells.map(c=>JSON.stringify(c.where))).sort();
  const key=await digest(['rate-layout-v1',brokers[0]||'',domains[0]||'',shape]);
  const usable=cells.filter(c=>c.value&&byField(c.field).length===1&&!(c.field==='gross'&&lines.some(s=>foreign.test(s))));
  if(!usable.length)return null;
  return {key,cells:await Promise.all(usable.map(async c=>({field:c.field,value:c.value,anchor:await digest([key,c.field,c.where])})))};
}

export function learnRateRules(index,values){
  if(!index?.cells||!values)return [];
  const value=field=>typeof values.get==='function'?values.get(field):values[field];
  return index.cells.filter(c=>canonical(validated(c.field,value(c.field),true))===canonical(c.value))
    .slice(0,24).map(({field,anchor})=>({field,anchor}));
}

export function applyRateRules(index,rules,reading){
  if(!index?.cells||!Array.isArray(rules)||!reading||reading.invalidDocument||reading.identifiedRate===false)return {};
  const blocked=(reading.warnings||[]).some(w=>/conflict|different .+ values|multiple (?:load|order|shipment)|single rate confirmation/i.test(w));
  if(blocked||index.cells.some(c=>['broker','loadNumber'].includes(c.field)&&clean(reading[c.field])&&canonical(reading[c.field])!==canonical(c.value)))return {};
  const out={};
  for(const {field,anchor,value} of index.cells){
    if(clean(reading[field])||!rules.some(r=>r?.field===field&&r.anchor===anchor))continue;
    if(reading.extraStops?.length&&!['broker','brokerEmail','brokerPhone','loadNumber','gross'].includes(field))continue;
    out[field]=value;
  }
  return out;
}
