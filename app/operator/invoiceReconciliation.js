// Only the owner projection supplies these fields. Source and delivery status
// continue to come from the existing billing RPC, never from an uploaded row.
const reference=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value.trim())?value.trim().toUpperCase():'';
const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'});
function localDay(stamp){
  if(!stamp||!Number.isFinite(Date.parse(stamp)))return '';
  const parts=Object.fromEntries(dateFormat.formatToParts(new Date(stamp)).map(x=>[x.type,x.value]));
  return [parts.year,parts.month,parts.day].join('-');
}
export function reconciliationInfo(billing){
  const meta=billing?.reconciliation;
  if(!meta||!['paid','invoiced'].includes(billing.status)||
    !Number.isSafeInteger(meta.cents)||meta.cents<1||
    typeof meta.autoLinked!=='boolean'||typeof meta.fundingReview!=='boolean'||
    (billing.invoice_total_cents!=null&&meta.cents!==billing.invoice_total_cents))return null;
  const paid=billing.status==='paid',received=billing.firstlineDelivery==='received';
  const candidate=!paid&&['pending','failed'].includes(billing.firstlineDelivery)
    &&typeof meta.recognizedAt==='string'&&Number.isFinite(Date.parse(meta.recognizedAt))
    &&Date.parse(meta.recognizedAt)>=Date.parse(billing.invoiced_at);
  const receipt=received?meta.autoLinked?'linked':'recorded':candidate?'recognized':'';
  const payment=paid?(billing.source==='funding'?'funded':'paid'):meta.fundingReview?'review':'';
  return {cents:meta.cents,receipt,payment,recognizedAt:candidate?meta.recognizedAt:null};
}
export function reconciliationLabel(info){
  if(!info)return '';
  const receipt={linked:'Reply linked automatically',recorded:'Receipt on file',recognized:'Reply found · verify the original'}[info.receipt];
  const payment={funded:'Verified factor funding',paid:'Payment recorded by office',review:'Funding evidence needs review'}[info.payment];
  return [receipt,payment].filter(Boolean).join(' · ');
}

function cents(value){
  if(!/^\$?(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(value))return null;
  const [whole,part='']=value.replace('$','').split('.');
  return Number(whole)*100+Number(part.padEnd(2,'0'));
}

// Deliberately bounded four-column statement format. No spreadsheet formulas,
// fuzzy matching, amount-only matches, uploads to storage or payment writes.
const fields='Invoice,Deposit,Fee,Date';
export function compareDeposits(text,rows,now=Date.now()){
  if(typeof text!=='string'||text.length>50000)throw Error('Use up to 50,000 characters per comparison.');
  const lines=text.trim().split(/\r?\n/).filter(x=>x.trim());
  if(lines[0]?.replaceAll('\t',',').trim().toLowerCase()===fields.toLowerCase())lines.shift();
  if(!lines.length||lines.length>200)throw Error('Use 1–200 deposit rows.');
  const byNumber=new Map(),counts=new Map();
  for(const row of rows){
    const key=reference(row.number);
    if(!key)continue;
    if(byNumber.has(key))byNumber.set(key,null);
    else byNumber.set(key,row);
  }
  const parsed=lines.map((line,i)=>{
    const parts=line.split(line.includes('\t')?'\t':',').map(s=>s.trim());
    const [raw,amount='',fee='',day='']=parts;
    const key=reference(raw);
    if(key)counts.set(key,(counts.get(key)||0)+1);
    return {index:i+1,key,net:cents(amount),fee:cents(fee),day,columns:parts.length};
  });
  const today=localDay(new Date(now).toISOString());
  return parsed.map(({index,key,net,fee,day,columns})=>{
    const candidate=byNumber.get(key);
    // Only display a known, scoped invoice reference. Never echo arbitrary
    // memo text, account numbers or formulas from an unrecognized file.
    const mismatch=reason=>({index,number:candidate?.number||null,reason,match:false});
    if(columns!==4||!key||!net||fee===null||!/^\d{4}-\d{2}-\d{2}$/.test(day)
      ||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)return mismatch('Check all four fields.');
    if(day>today)return mismatch('Future date. Verify the posted deposit.');
    if(counts.get(key)!==1||candidate===null)return mismatch('Repeated invoice. Compare it manually.');
    if(!candidate?.reconciliation)return mismatch('No unique invoice in the current records.');
    if(candidate.group==='paid'||['paid','funded'].includes(candidate.reconciliation.payment))
      return mismatch('Already recorded. Check for a duplicate entry.');
    if(candidate.review||!['received','invoiced','pending'].includes(candidate.group)||!localDay(candidate.invoiceDate)||
      day<localDay(candidate.invoiceDate)||candidate.reconciliation.receipt==='recognized')
      return mismatch('Resolve the date or invoice evidence first.');
    if(net+fee!==candidate.reconciliation.cents||candidate.cents!==net+fee)
      return mismatch('Deposit plus fee differs from the invoice.');
    return {index,number:candidate.number,match:true,net,fee,day,operatorId:candidate.operatorId,loadId:candidate.load_id};
  });
}

// A missing provider acknowledgment remains in the monitor. Keep only a
// verified, current receipt for that exact send out of the action list.
export function isProviderOnly(issue){
  return issue?.module==='invoice_delivery'&&issue.reason==='awaiting_provider'
    &&issue.receiptOnFile===true&&issue.sourceNotRechecked===false;
}
