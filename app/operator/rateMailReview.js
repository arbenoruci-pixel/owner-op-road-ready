// The owner still chooses the driver and reviews broker requirements.
const text=(v,max=1000)=>typeof v==='string'&&v.length<=max?v.trim():'';
const number=v=>text(v,120).toUpperCase();
const amount=v=>Number.isSafeInteger(v)&&v>0?(v/100).toFixed(2):'';
const infoSheet=row=>row.mailClass==='supporting'||row.mailClass==='sheet_review'||
  /^Carrier[ _-]+Info[ _-]+Sheet([ _-].*)?[.]pdf$/i.test(row.name||'');
const priority=row=>row.autoState==='review'||row.mailClass==='sheet_review'?0:1;

// Existing loads and carrier instructions may be read, never sent straight
// to the new-load form, including when an older server omitted mailClass.
export function referenceOnly(row){
  return infoSheet(row)||['existing_load','revised_or_cancelled'].includes(row.reason);
}

export function hasTqlPair(rows){
  const candidates=rows.filter(row=>!referenceOnly(row)&&
    (/@(?:[\w-]+\.)*tql\.com$/i.test(row.sender||'')||/\b(TQL|Total Quality Logistics)\b/i.test(row.extracted?.broker||row.subject||'')));
  return candidates.some(a=>candidates.some(b=>a.id!==b.id&&a.sender&&a.sender===b.sender&&
    a.subject&&a.subject===b.subject&&a.receivedAt&&a.receivedAt===b.receivedAt));
}

function reviewRoute(fields){
  const steps=Array.isArray(fields.steps)?fields.steps.filter(s=>s?.kind==='pickup'||s?.kind==='delivery'):[];
  const endpoints=[text(fields.pickup_address),text(fields.delivery_address)];
  if(steps.length>2){
    const stops=steps.map(s=>text(s.address)||text(s.place));
    if(stops.every(Boolean))return stops.join(' → ');
    return steps.length+' stops · Check route on PDF';
  }
  if(!endpoints.every(Boolean))return '';
  return endpoints[0]===endpoints[1]?endpoints[0]+' · Check intermediate stops on PDF':endpoints.join(' → ');
}

export function inboxView(state,error){
  const rows=[...(state?.files||[])].sort((a,b)=>priority(a)-priority(b));
  const total=state?.total??rows.length;
  const count=state?.reviewCount??rows.filter(r=>priority(r)===0).length;
  const status=error?'Retry':!state?'Checking…':count?count+' to review':!state.enabled?'Paused':
    total?total+' pending':state.pendingMessages?'Checking PDFs':'Up to date';
  return {rows,total,status};
}

export function reviewSummary(row){
  const x=row.extracted||{},f=x.fields||x;
  const route=reviewRoute(f);
  const rate=amount(f.gross_cents);
  const issue={rate:'Check the carrier rate',carrier:'Verify the carrier',document:'Check the document type',
    appointment:'Verify appointment times',route:'Check stops and their order',zone:'Verify the stop time zone',
    address:'Verify the stop address',identity:'Check the broker and load number',instructions:'Verify dispatch instructions',
    broker_contact:'Verify the broker contact',multiple_files:'Check the other attachments in this email',
    assignment:'Check the driver’s loads before assigning',control_paused:'Automatic import is paused',
    retry_budget:'The automatic reading budget is unavailable'};
  const key=text(row.reason).replace(/^rate_review_/,'');
  const reason=row.mailClass==='supporting'?'Supporting PDF · No assignment needed':
    infoSheet(row)?'Check the carrier information sheet against the original load':
    row.autoState==='reading'?'Reading PDF':row.autoState==='retry'?'Waiting for another check':
    row.reason==='driver_unclear'?'Choose a driver':
    row.reason==='existing_load'?'Compare this PDF with the existing load':
    row.reason==='revised_or_cancelled'?'Possible revision or cancellation. Check the original load.':
    row.autoState==='review'?(Object.hasOwn(issue,key)?issue[key]:'Review the original PDF'):'';
  const heading=[text(x.loadNumber,120)&&'#'+text(x.loadNumber,120),text(x.broker,200),rate&&'$'+rate].filter(Boolean).join(' · ');
  return {heading,reason,route,driver:text(x.driverName,200)};
}

function stopFields(fields,kind,step){
  const at=fields[kind+'_at']||step?.at,zone=text(fields[kind+'_timezone']||step?.zone,80);
  const out={
    [kind]:text(fields[kind+'_address']||step?.address),
    [kind==='pickup'?'pu':'del']:text(fields[kind+'_number']||step?.reference,200),
    [kind+'Place']:text(step?.place),[kind+'Window']:text(step?.schedule),
    [kind+'Instructions']:text(step?.detail,2000)
  };
  // Appointments must be absolute instants with a local zone. Do not use
  // the viewer's phone zone or manufacture an instant from a printed window.
  if(zone&&/(?:Z|[+-]\d\d:\d\d)$/i.test(text(at,60))&&Number.isFinite(Date.parse(at))){
    try{
      new Intl.DateTimeFormat('en-US',{timeZone:zone});
      out[kind+'At']=at;out[kind+'Tz']=zone;
    }catch{/* The printed window remains available for manual review. */}
  }
  return out;
}

// Called once after verifying the original and applying the office's saved
// layout, before any editable controls are mounted. Keep local evidence first.
export function prefillRateReview(local,row,toStop){
  const x=row?.extracted,f=x?.fields;
  if(local.invalidDocument||row?.autoState!=='review'||row.reason!=='driver_unclear'||!f||!number(x.loadNumber)||
    (local.loadNumber&&number(local.loadNumber)!==number(x.loadNumber)))return local;
  const steps=Array.isArray(f.steps)?f.steps:[];
  const route=steps.filter(s=>s?.kind==='pickup'||s?.kind==='delivery');
  const data={...local},patch={loadNumber:text(x.loadNumber,120),broker:text(x.broker,200),
    brokerPhone:text(x.brokerPhone,80),reeferInstructions:text(f.reefer_instructions,2000),
    steps:text(steps.find(s=>s?.title==='Dispatch instructions')?.detail,2000)};
  if(/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(text(x.brokerEmail,254)))patch.brokerEmail=text(x.brokerEmail,254);
  if(!local.uncertainTotal)patch.gross=amount(f.gross_cents);
  for(const kind of ['pickup','delivery']){
    const step=kind==='pickup'?route[0]:route.at(-1);
    if(step&&step.kind!==kind)continue;
    const stop=stopFields(f,kind,step);
    if(local[kind+'At']||local[kind+'Tz']&&local[kind+'Tz']!==stop[kind+'Tz']){
      delete stop[kind+'At'];delete stop[kind+'Tz'];
    }
    Object.assign(patch,stop);
  }
  for(const [k,v] of Object.entries(patch))if(v&&!String(local[k]??'').trim())data[k]=v;
  if(!local.extraStops?.length&&route.length>2&&route.length<=48&&route[0].kind==='pickup'&&route.at(-1).kind==='delivery'&&
     route.slice(1,-1).every(s=>text(s.address))){
    data.extraStops=route.slice(1,-1).map(s=>toStop(stopFields({},s.kind,s),s.kind));
  }
  return {...data,mailReview:true};
}
