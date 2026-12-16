// Pure, bounded operational intake. Evidence comes from the current message,
// never from a previous shipment or from an AI-generated instruction.
const tidy=s=>String(s??'').replace(/\s+/g,' ').trim();
const patterns=[
 ['pickup_ref',/\b(?:pu|p\/u|pick[ -]?up)\s*(?:#|number\b|no\.?)\s*[:#]?\s*(?:[a-z0-9][a-z0-9-]{2,}|\d{1,2})\b/i],
 ['count_check',/\b(?:pics?|pictures?|photos?|images?)\b.{0,150}\b(?:boxes|cases|cartons|produce|product|cargo|pallets)\b|\b(?:boxes|cases|cartons|produce|product|cargo|pallets)\b.{0,120}\b(?:pics?|pictures?|photos?|images?)\b/i],
 ['delivery',/\b(?:check[ -]?out|dock[ -]?out)\s+time\b/i],
 ['pod',/\b(?:clean\s+(?:bills|paperwork)|signed\s+(?:bills|delivery receipt)|proof of delivery|PODs?)\b/i],
 ['lumper',/\b(?:lumper|unloading fee|unloading receipt)\b/i],
 ['tracking',/\b(?:missing asset id|tracking (?:is )?active|load track (?:has been )?started|trucker tools|tracking required)\b/i],
 ['delay',/\b(?:place|facility|warehouse|shipper|receiver|gate)\s+(?:is\s+)?closed\b|\b(?:they(?:'re| are)|facility|shipper)\s+open(?:s)?\s+at\b/i],
 ['updates',/\b(?:message|notify|update|let us know|call|tell us)\b.{0,130}\b(?:once|when|after)\b.{0,60}\b(?:checked in|loaded|unloaded|empty)\b/i],
 ['appointment',/\b(?:appointment|appt|reschedule|pickup time|delivery time)\b/i],
 ['loaded_documents',/\b(?:send|submit|email|provide)\b.{0,150}\b(?:BOLs?|bill of lading|reefer (?:photo|picture))\b/i],
 ['pre_cool',/\bpre[ -]?cool(?:ed)?\b/i],
 ['temperature',/\b(?:reefer|pulp temp|setpoint|set point)\b/i],
 ['securement',/\b(?:seal(?:ed|ing)?|load locks?)\b/i],
 ['detention',/\b(?:detention|layover|TONU)\b/i],
 ['scale',/\b(?:scale ticket|scale after|scale immediately|weigh station)\b/i],
 ['billing',/\b(?:invoice|factoring|payment terms)\b/i],
 ['dispatch',/\b(?:reply all|after hours|driver information|driver info|driver(?:'s)? (?:full )?name|who is (?:the )?(?:assigned )?driver|truck\/trailer)\b/i]
];
export const validCategories=new Set(['pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other']);
export function template(value){
  return tidy(value).toLowerCase().replace(/https?:\/\/\S+/g,'<url>')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/g,'<email>')
    .replace(/\b(?:\d[\d,.]*\d|\d)\b/g,'<n>');
}
async function hash(value){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,'0')).join('');
}
export const patternKey=(scope,quote)=>hash(JSON.stringify(['broker-rule-v1',scope,template(quote)]));
export const digestPayload=value=>hash(value);
const action=/\b(?:please|must|required|need(?:s|ed)?|send|submit|provide|confirm|ensure|remember|before|within|do not|missing|deadline|mandatory|notify|report|attach|upload|verify|due|message)\b/i;
const notificationNoise=/^(?:latest message from\s*(?:ai|driver\s*via\s*sms|team member)|if you do not want to receive these emails, please update your notification settings from settings\s*>\s*profile)[.!]?\s*$/i;
const boiler=/^(?:hello[,!]?|good (?:morning|evening|afternoon)[,!]?|thank(?:s| you)(?: very much)?[.!]?|view conversation|open in chain|recent conversation|showing latest \d+ messages|new message from|latest message from|you received this email|unsubscribe|click here|contact support)\b/i;
// Dispatch and Broker Watch use the same instruction for matching. Drop only
// the greeting prefix so the boilerplate filter keeps the rest of the line.
// Preserve qualifications, signs, reference IDs and the full source body.
const greeting=/^(?:hello|good (?:morning|evening|afternoon)|thank(?:s| you)(?: very much)?)(?: (?:team|all|everyone))?(?:[,!:.]\s*| (?=please\b))(?=[a-z])/i;
export const instructionText=quote=>tidy(quote)
  .replace(/^(?:(?:[•*-]|\d{1,2}[.)])\s+)+(?=[a-z])/i,'')
  .replace(greeting,'');
const valueLabel=/(?:\b(?:appointment|appt|time|window|deadline|reefer|temp|temperature|set ?point|seal|pickup|pu|reference|ref|number|no\.?)|#)\s*:?\s*$/i;
const numericValue=/^(?:[+-]? ?\d+(?:\.\d+)?(?: ?°? ?[FC])?\.?$|\d{1,2}:\d{2})/i;
// Outlook may wrap a field value onto the next line. Join only clear numeric
// continuations, leaving independent instructions and blank lines separate.
export function brokerLines(text){
  const lines=[];
  for(const line of text.split('\n')){
    if(lines.length&&valueLabel.test(lines.at(-1))&&numericValue.test(tidy(line)))lines[lines.length-1]+=' '+line;
    else lines.push(line);
  }
  return lines;
}
export function splitBrokerSentences(line){
  // Split “Pickup # 12. Send BOL” after 12, and “Check seal. 2. Send BOL”
  // before the numbered item. A leading numeric identifier stays with its text.
  const parts=tidy(line).split(/(?<=[.!?]) (?=[A-Z][a-z])|(?<=[.!?:;]) (?=\d{1,2}\. [A-Za-z])| (?=\d{1,2}\) [A-Za-z])/);
  const clauses=[];
  for(const part of parts){
    const previous=clauses.at(-1);
    const leadingId=/^(?:[•*-] )*[+#-]? ?\d+\.$/.test(previous);
    const reference=valueLabel.test(previous)&&/^\d{1,2}\.(?: |$)/.test(part);
    if(leadingId||reference)clauses[clauses.length-1]+=' '+part;
    else clauses.push(part);
  }
  return clauses;
}
// Only a recognized notification heading owns a clock. Other times can be
// broker deadlines or appointment windows and must remain in the current quote.
const timedHeading=/^\s*latest message from\s*(?:ai|driver\s*via\s*sms|team member)\s*\d{1,2}:\d{2}\s*(?:AM|PM)\s*[ECMP][SD]T\b\s*/i;
export function extractOperationalQuotes(body){
  const raw=String(body??'').replace(/\r\n?/g,'\n').slice(0,24000);
  const current=raw.split(/^\s*(?:-{2,}\s*Original Message\s*-{2,}|On .{1,180} wrote:|From:\s+.+@.+)\s*$/im)[0];
  const pieces=brokerLines(current).flatMap(line=>splitBrokerSentences(line.replace(timedHeading,'')))
    .map(instructionText)
    .filter(x=>x.length>=4&&x.length<=500&&!boiler.test(x)&&!notificationNoise.test(x)&&!/^https?:\/\//i.test(x));
  const rows=[],seen=new Set();
  for(const quote of pieces){
    const category=patterns.find(([,rx])=>rx.test(quote))?.[0]||'';
    if(!category&&!action.test(quote))continue;
    const key=quote.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);rows.push({quote,category,origin:category?'local':'unclassified'});
  }
  return rows.slice(0,12);
}
export async function prepareOperationalRows(scope,body){
  return Promise.all(extractOperationalQuotes(body).map(async row=>({...row,key:await patternKey(scope,row.quote)})));
}
export function applyApprovedPatterns(rows,memory){
  // An office-reviewed correction outranks a heuristic or an earlier model
  // suggestion. Keys already bind the normalized text to its broker scope;
  // only the category/provenance changes, never the current quoted facts.
  return rows.map(row=>memory&&Object.hasOwn(memory,row.key)&&validCategories.has(memory[row.key])
    ?{...row,category:memory[row.key],origin:'learned'}:row);
}
export function applyAutoCategories(rows,suggestions){
  return rows.map((row,index)=>!row.category&&validCategories.has(suggestions?.[index])?{...row,category:suggestions[index],origin:'ai'}:row);
}
