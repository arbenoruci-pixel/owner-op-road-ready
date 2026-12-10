// Explicit form assistance only. Every value remains a suggestion for review;
// this helper cannot choose a driver, create a stop or assign a load.
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';

const singleLine=value=>typeof value==='string'&&value===value.trim()&&value.length>0&&!/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
const unique=values=>[...new Set(values)];
const money='(?:\\$\\s*)?(?:\\d{1,12}|\\d{1,3}(?:,\\d{3})+)(?:\\.\\d{1,2})?';
const totalLabel=new RegExp('^(?:total(?:\\s+(?:carrier\\s+)?(?:pay|rate|amount))?|(?:agreed|all[- ]in|flat)\\s+(?:carrier\\s+)?(?:pay|rate)|carrier\\s+(?:pay|rate)|amount to be paid)\\s*[:=-]?\\s*(?:USD\\s*)?('+money+')(?:\\s*USD)?$','i');
const amount=value=>parseUSDCents(value.replace(/^\$\s+/,'$'));

function printedDate(value){
  const iso=/^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(value);
  const us=/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/.exec(value);
  if(!iso&&!us)return false;
  const [year,month,day]=iso?iso.slice(1).map(Number):[Number(us[3]),Number(us[1]),Number(us[2])];
  const date=new Date(Date.UTC(year,month-1,day));
  return year>=2000&&year<=2200&&date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day;
}

export function rateSuggestionsForForm(suggestions,pageText,current={},options={}){
  const lines=new Set(typeof pageText==='string'?pageText.split(/\r?\n/).map(line=>line.trim()):[]);
  const linked=(Array.isArray(suggestions)?suggestions:[]).filter(s=>
    singleLine(s?.value)&&s.value.length<=180&&singleLine(s.quote)&&s.quote.length<=240&&
    // A substring can omit a currency, unit, fee label or part of an ID.
    // Partial quotations remain visible for review but cannot fill the form.
    s.quote.includes(s.value)&&lines.has(s.quote));
  const patch={},edited=new Set(options.edited||[]);
  const put=(name,value)=>{
    if(value&&!String(current[name]??'').trim()&&!edited.has(name))patch[name]=value;
  };
  const one=key=>{
    const entries=linked.filter(s=>s.key===key);
    return unique(entries.map(s=>s.value)).length===1?entries[0]:null;
  };
  const load=one('loadNumber');
  const printedLoad=load?.quote.match(/^(?:load|order|(?:TQL\s+)?P\.?O\.?)\s*(?:(?:number|no\.?|id)\s*)?[:#]?\s*([A-Z0-9._/-]{1,120})$/i)?.[1];
  if(load&&printedLoad===load.value&&/\d/.test(load.value))put('loadNumber',load.value);
  const total=one('totalRate');
  if(total&&options.allowTotal!==false){
    const printed=totalLabel.exec(total.quote)?.[1];
    try{
      const cents=amount(total.value);
      if(printed&&cents>0&&amount(printed)===cents)put('gross',Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0'));
    }catch{ /* Keep ambiguous amounts for source review. */ }
  }
  if(!options.hasExtraStops){
    for(const [key,name] of [['shipper','pickupPlace'],['consignee','deliveryPlace']]){
      const found=one(key);
      const label=key==='shipper'?'(?:shipper|ship from|pickup(?: (?:place|facility))?)':'(?:consignee|receiver|ship to|delivery(?: (?:place|facility))?)';
      const printed=found?.quote.match(new RegExp('^'+label+'\\s*[:=-]\\s*(.+)$','i'))?.[1];
      if(found&&(found.quote===found.value||printed===found.value)&&isDocumentParty(found.value)&&!/^\d|[:@]/.test(found.value)&&found.value.length<=180)put(name,found.value);
    }
    // Preserve the printed date/window. Appointment and time zone stay explicit.
    for(const [key,name] of [['pickupDate','pickupWindow'],['deliveryDate','deliveryWindow']]){
      const found=one(key);
      const label=key==='pickupDate'?'(?:pick[ -]?up|loading)':'(?:delivery|drop|unloading)';
      const printed=found?.quote.match(new RegExp('^'+label+'(?: date| window| time)?\\s*[:=-]\\s*(.+)$','i'))?.[1];
      if(found&&(found.quote===found.value||printed===found.value)&&printedDate(found.value))put(name,found.quote);
    }
  }
  const clauses=unique(linked.filter(s=>['specialInstructions','feeTerms','stopDetail'].includes(s.key)&&s.value===s.quote).map(s=>s.quote));
  const instructions=clauses.join('\n');
  if(instructions.length<=2000)put('steps',instructions);
  return patch;
}
