// Keep routine seal reminders in the full reader. Match the entire sentence
// so a numbered seal, exception, photo, or release condition still surfaces.
const routineSeal = /^(?:[-•*]\s*)?(?:do\s+not|don['’]t|never)\s+break\s+(?:the\s+)?seal\s*[.!;]*$/i;

export function stopPreviewItems(items){
  return items.filter(item=>!routineSeal.test(item.body.trim()));
}

// Surface existing stop-scoped instructions. Never infer an appointment,
// temperature, release permission, or required document from another stop.
export function stopEssentials(items,stop){
  const handled=Boolean(stop.terminalProgress?.handledAt),seen=new Set();
  return (items||[]).map((item,index)=>{
    const text=String(item.body||'').trim();
    let priority=0,label=item.label||'Stop instruction';
    if(/\b(temperature|reefer|continuous|cycle sentry|set[ -]?point)\b/i.test(text)){priority=80;label='Temperature';}
    if(/\b(gate|entrance|check[ -]?in|pickup (?:number|reference)|appointment)\b/i.test(text)){priority=handled?30:90;label='Arrival & check-in';}
    if(/\b(before (?:leaving|departing)|broker (?:approval|release|clearance)|wait (?:for|until))\b/i.test(text)){priority=handled?110:65;label='Before leaving';}
    if(/\b(BOL|POD|signed|seal|cargo (?:photo|picture))\b/i.test(text)){priority=handled?100:55;label='Paperwork & photos';}
    if(/\b(penalt(?:y|ies)|deduction|forfeit|chargeback|do not|must not|prohibited)\b/i.test(text)){priority+=35;}
    return {text,label,priority,index};
  }).filter(item=>item.text&&item.priority&&!seen.has(item.text)&&(seen.add(item.text),true))
    .sort((a,b)=>b.priority-a.priority||a.index-b.index).slice(0,2);
}
