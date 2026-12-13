/* Minimum federal interstate CDL baseline; office confirms applicability. */
export const RULES = [
  {
    "key": "cdl",
    "title": "CDL",
    "cfr": "49 CFR 383.23; 391.11",
    "actor": "driver",
    "period": "expiry",
    "critical": true,
    "wallet": [
      "license"
    ],
    "hint": "Verify license class, validity and endorsements.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "application",
    "title": "Driver application",
    "cfr": "49 CFR 391.21; 391.51(b)(1)",
    "actor": "driver",
    "period": "once",
    "critical": true,
    "wallet": [],
    "hint": "Signed application including required employment history.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "medical",
    "title": "Medical certification",
    "cfr": "49 CFR 391.41; 391.51(b)(6)",
    "actor": "office",
    "period": "expiry",
    "critical": true,
    "wallet": [
      "medical"
    ],
    "hint": "Verify required CDLIS MVR medical status; a paper card alone is not automatically sufficient.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "mvr_initial",
    "title": "Initial driving records",
    "cfr": "49 CFR 391.23(a)(1); 391.51",
    "actor": "office",
    "period": "once",
    "critical": false,
    "wallet": [],
    "hint": "Licensing authority records for the preceding three years, within the applicable 30-day window.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "prior_employer",
    "title": "Previous employer safety history",
    "cfr": "49 CFR 391.23; 391.53",
    "actor": "office",
    "period": "once",
    "critical": false,
    "wallet": [],
    "hint": "Required responses, documented good-faith attempts, or evidence of applicability.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "road_test",
    "title": "Road test or permitted equivalent",
    "cfr": "49 CFR 391.31; 391.33; 391.51",
    "actor": "office",
    "period": "once",
    "critical": true,
    "wallet": [
      "license"
    ],
    "hint": "Road test certificate or acceptable equivalent.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "mvr_annual",
    "title": "Annual MVR",
    "cfr": "49 CFR 391.25(a)",
    "actor": "office",
    "period": "annual",
    "critical": true,
    "wallet": [],
    "hint": "Official annual driving record inquiry.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "mvr_review",
    "title": "Annual driving record review",
    "cfr": "49 CFR 391.25(c)",
    "actor": "office",
    "period": "annual",
    "critical": true,
    "wallet": [],
    "hint": "Required review note with reviewer name and date.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "drug_pre",
    "title": "Pre-employment drug test",
    "cfr": "49 CFR 382.301",
    "actor": "office",
    "period": "once",
    "critical": true,
    "wallet": [],
    "hint": "Verified negative result or documented legal exception.",
    "conditional": false,
    "restricted": true,
    "leased": false,
    "operational": false
  },
  {
    "key": "clearinghouse_pre",
    "title": "Pre-employment Clearinghouse",
    "cfr": "49 CFR 382.701(a)",
    "actor": "office",
    "period": "once",
    "critical": true,
    "wallet": [],
    "hint": "Official full query and permitted status.",
    "conditional": false,
    "restricted": true,
    "leased": false,
    "operational": false
  },
  {
    "key": "clearinghouse_annual",
    "title": "Annual Clearinghouse",
    "cfr": "49 CFR 382.701(b)",
    "actor": "office",
    "period": "annual",
    "critical": true,
    "wallet": [],
    "hint": "Official query at least every 12 months and required follow-up.",
    "conditional": false,
    "restricted": true,
    "leased": false,
    "operational": false
  },
  {
    "key": "random_pool",
    "title": "Random testing program",
    "cfr": "49 CFR 382.305",
    "actor": "office",
    "period": "ongoing",
    "critical": true,
    "wallet": [],
    "hint": "Verify active inclusion and testing obligations.",
    "conditional": false,
    "restricted": true,
    "leased": false,
    "operational": false
  },
  {
    "key": "drug_policy",
    "title": "Drug and alcohol policy receipt",
    "cfr": "49 CFR 382.601(d)",
    "actor": "driver",
    "period": "once",
    "critical": false,
    "wallet": [],
    "hint": "Signed receipt of required policy and educational materials.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "lease",
    "title": "Owner-operator lease",
    "cfr": "49 CFR 376.11; 376.12",
    "actor": "driver",
    "period": "contract",
    "critical": true,
    "wallet": [
      "lease"
    ],
    "hint": "Signed lease when applicable; verify effective dates and terms.",
    "conditional": false,
    "restricted": false,
    "leased": true,
    "operational": false
  },
  {
    "key": "previous7",
    "title": "Previous seven days on-duty statement",
    "cfr": "49 CFR 395.8(j)(2)",
    "actor": "driver",
    "period": "once",
    "critical": false,
    "wallet": [],
    "hint": "When using a driver for the first time or intermittently, as applicable.",
    "conditional": true,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "medical_variance",
    "title": "Medical variance",
    "cfr": "49 CFR 391.51(b)(7)",
    "actor": "office",
    "period": "expiry",
    "critical": true,
    "wallet": [],
    "hint": "Only when a variance or exemption applies.",
    "conditional": true,
    "restricted": false,
    "leased": false,
    "operational": false
  },
  {
    "key": "limited_consent",
    "title": "Limited Clearinghouse query consent",
    "cfr": "49 CFR 382.703",
    "actor": "driver",
    "period": "contract",
    "critical": false,
    "wallet": [],
    "hint": "Only when limited query is used.",
    "conditional": true,
    "restricted": true,
    "leased": false,
    "operational": false
  },
  {
    "key": "hos_archive",
    "title": "Logbook archive",
    "cfr": "49 CFR 395.8(k); 395.22(i)",
    "actor": "office",
    "period": "archive",
    "critical": false,
    "wallet": [],
    "hint": "Manual office import every three months. Save provider-original electronic exports, signatures, corrections and unidentified driving records as applicable. Preserve underlying records and an independent ELD backup continuously for at least six months; obtain records sooner for audit, departure or provider change.",
    "conditional": false,
    "restricted": false,
    "leased": false,
    "operational": true
  },
  {
  "key": "owner_snapshot",
  "title": "Owner logbook source backup",
  "cfr": "Internal backup workflow",
  "actor": "office",
  "period": "snapshot",
  "critical": false,
  "wallet": [],
  "hint": "Preserves the original cloud day records for this owner. This is a safety copy, not verified legal log coverage.",
  "conditional": false,
  "restricted": true,
  "leased": false,
  "operational": true,
  "ownerOnly": true
},
  {"key":"company_financial","title":"Financial responsibility (MCS-90 / equivalent)","cfr":"49 CFR 387.7(d)","scope":"company","period":"contract","wallet":["insurance","carrier_document"],"hint":"Verify MCS-90, MCS-82 or authorized self-insurance proof and continuous coverage; a COI alone is insufficient.","conditional":false,"actor":"office","critical":true,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"company_ucr","title":"UCR registration","cfr":"49 USC 14504a","scope":"company","period":"expiry","wallet":["permit","carrier_document"],"hint":"Only when applicable; verify registration for the applicable year.","conditional":true,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"company_ifta","title":"IFTA license","cfr":"IFTA Agreement; base jurisdiction","scope":"company","period":"expiry","wallet":["permit","carrier_document"],"hint":"Only when applicable; verify base-jurisdiction license and renewal.","conditional":true,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"asset_registration","title":"Registration / IRP cab card","cfr":"Applicable state / IRP rules","scope":"asset","period":"contract","wallet":["registration","permit"],"hint":"Verify the exact VIN/unit and expiry if time-limited. Permanent registration can have no expiry.","conditional":false,"actor":"office","critical":true,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"asset_annual","title":"Annual DOT inspection","cfr":"49 CFR 396.17; 396.21","scope":"asset","period":"annual","wallet":["inspection"],"hint":"Verify this truck or trailer passed. The reminder uses the inspection anniversary conservatively; qualifying state inspections have a separate month-end rule.","conditional":false,"actor":"office","critical":true,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_accident_report","title":"Required accident reports","cfr":"49 CFR 390.15(b)(2)","scope":"event","period":"once","wallet":["other","carrier_document"],"hint":"Retain all governmental/insurer-required reports. Confirm the entire required set before marking complete.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_roadside_report","title":"Roadside inspection report","cfr":"49 CFR 396.9(d)","scope":"event","period":"once","wallet":["inspection"],"hint":"Keep the original, including all defects/violations.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_roadside_cert","title":"Carrier certification of corrections","cfr":"49 CFR 396.9(d)(3)(i)","scope":"event","period":"once","wallet":["inspection"],"hint":"Complete required certification within 15 days. Unsafe/OOS defects require correction before operation.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_roadside_return","title":"Return completed report","cfr":"49 CFR 396.9(d)(3)(ii)","scope":"event","period":"once","wallet":[],"hint":"Only when the issuing State agency requests return; deadline 15 days.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_dvir","title":"Signed defect DVIR","cfr":"49 CFR 396.11(a)(2)","scope":"event","period":"once","wallet":["inspection"],"hint":"Required signed vehicle defect report where applicable; no routine no-defect report.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_dvir_cert","title":"Repair / unnecessary repair certification","cfr":"49 CFR 396.11(a)(3)","scope":"event","period":"once","wallet":["inspection"],"hint":"Document required repair or determination that repair is unnecessary before operating again.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true},
  {"key":"event_dvir_review","title":"Driver review certification","cfr":"49 CFR 396.11(a)(4); 396.13","scope":"event","period":"once","wallet":["inspection"],"hint":"Keep required driver review certification with defect report.","conditional":false,"actor":"office","critical":false,"restricted":false,"leased":false,"operational":false,"ownerOnly":true}
];
export function validDay(x){return typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x+"T12:00:00Z"))&&new Date(x+"T12:00:00Z").toISOString().slice(0,10)===x}

export function dayShift(x,n){const d=new Date(x+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}

export function yearDue(x){if(!validDay(x))return null;const [y,m,d]=x.split("-").map(Number);const max=new Date(Date.UTC(y+1,m,0)).getUTCDate();return [y+1,String(m).padStart(2,"0"),String(Math.min(d,max)).padStart(2,"0")].join("-")}

export function closedQuarter(today){if(!validDay(today))throw Error("Invalid assessment date");const [y,m]=today.split("-").map(Number);const first=Date.UTC(y,Math.floor((m-1)/3)*3,1,12);return {start:new Date(Date.UTC(y,Math.floor((m-1)/3)*3-3,1,12)).toISOString().slice(0,10),end:dayShift(new Date(first).toISOString().slice(0,10),-1)};}
export function validServiceHistory(history){
 if(!history||!validDay(history.reviewed_from)||!validDay(history.reviewed_through)||history.reviewed_from>history.reviewed_through||!Array.isArray(history.periods)||history.periods.length>100)return false;
 let last=null;
 for(const p of history.periods){
  if(!validDay(p?.start_on)||!validDay(p?.end_on)||p.start_on<history.reviewed_from||p.end_on>history.reviewed_through||p.start_on>p.end_on||(last&&p.start_on<=last))return false;
  last=p.end_on;
 }
 return true;
}
export function parseArchiveGaps(text,start,end){
 if(!validDay(start)||!validDay(end)||start>end)throw Error('Choose the actual start and end dates first.');
 const dates=[...new Set(String(text||'').split(/[\s,;]+/).filter(Boolean))].sort();
 if(dates.length>366||dates.some(d=>!validDay(d)||d<start||d>end))throw Error('Enter missing dates as YYYY-MM-DD within the reviewed range.');
 return dates;
}
export function archiveCoverage(accepted,today,range=closedQuarter(today),history=null){
 const intervals=accepted.filter(x=>validDay(x.coverage_start)&&validDay(x.coverage_end)&&x.coverage_start<=x.coverage_end&&x.coverage_end<=today);
 let missing=0,unknown=0,outside=0,covered=0,required=0;
 const missing_days=[];
 const confirmed=validServiceHistory(history);
 for(let d=range.start;d<=range.end;d=dayShift(d,1)){
  const scopeKnown=confirmed&&d>=history.reviewed_from&&d<=history.reviewed_through;
  if(scopeKnown&&!history.periods.some(p=>p.start_on<=d&&d<=p.end_on)){outside++;continue;}
  if(!scopeKnown)unknown++;else required++;
  if(intervals.some(x=>x.coverage_start<=d&&d<=x.coverage_end&&!(x.coverage_gaps||[]).includes(d)))covered++;
  else {missing++;missing_days.push(d);}
 }
 return {...range,missing,unknown,outside,required,covered,missing_days};
}
export function automaticQuarterTimeline(rows,today){
 const last=closedQuarter(today),prior=closedQuarter(last.start);
 const groups=new Map([last,prior].map(q=>[q.start,{...q,versions:[]}]));
 for(const row of rows||[]){
  if(!validDay(row.quarter_start)||!validDay(row.quarter_end)||row.quarter_start>row.quarter_end||row.quarter_end>=today)continue;
  if(!groups.has(row.quarter_start))groups.set(row.quarter_start,{start:row.quarter_start,end:row.quarter_end,versions:[]});
  groups.get(row.quarter_start).versions.push(row);
 }
 return [...groups.values()].sort((a,b)=>b.start.localeCompare(a.start)).map(q=>{
  const versions=q.versions.sort((a,b)=>String(b.captured_at).localeCompare(String(a.captured_at))||Number(b.source_revision)-Number(a.source_revision));
  const latest=versions[0]||null;
  const total=Math.round((Date.parse(q.end+'T12:00:00Z')-Date.parse(q.start+'T12:00:00Z'))/86400000)+1;
  const absent=Array.isArray(latest?.absent_days)?latest.absent_days.length:null;
  return {...q,versions,latest,total,absent,status:!latest?'missing':absent===null||absent>0||latest.day_count!==total?'partial':'saved'};
 });
}
export function recentQuarterCoverage(accepted,today,history=null){
 const latest=closedQuarter(today);const prior=closedQuarter(latest.start);
 return [latest,prior].map(range=>archiveCoverage(accepted,today,range,history));
}

export function assess(rule,entries,today,history=null){const e=entries.filter(x=>x.requirement===rule.key);const accepted=e.filter(x=>x.uploaded&&x.decision==="verified"&&validDay(x.verified_on)&&x.verified_on<=today&&validDay(x.document_on)&&x.document_on<=today&&(rule.period!=='archive'||x.coverage_checked===true)).sort((a,b)=>b.document_on.localeCompare(a.document_on)||String(b.reviewed_at).localeCompare(String(a.reviewed_at)));const current=accepted[0]||null;const pending=e.some(x=>x.uploaded&&!x.decision);const incomplete=e.some(x=>!x.uploaded);let status="missing",due=null;
if(current){if(rule.period==="annual")due=yearDue(current.document_on);else if(["expiry","contract","ongoing"].includes(rule.period))due=current.due_on||null;if(["annual","expiry","ongoing"].includes(rule.period)&&!validDay(due))status="review";else if(due&&(!validDay(due)||due<current.document_on))status="review";else if(due&&due<today)status="expired";else if(due&&due<=dayShift(today,30))status="expiring";else if(rule.period==="archive"&&(!validDay(current.coverage_start)||!validDay(current.coverage_end)||current.coverage_start>current.coverage_end))status="review";else status="verified";}
else if(pending)status="pending";else if(incomplete)status="incomplete";else if(e.some(x=>x.decision==="rejected"))status="review";
const quarters=rule.period==='archive'?recentQuarterCoverage(accepted,today,history):[];const archive=quarters[0]||null;if(archive){if(quarters.some(q=>q.missing))status=current?'review':status;else if(quarters.some(q=>q.unknown))status='review';else status='verified';}return {...rule,current,pending,incomplete,due,status,archive,quarters,entries:e};}

export function checklist(operator,entries,today,conditionalKeys=[],history=null){if(!validDay(today))throw new Error("Invalid assessment date");return RULES.filter(r=>!r.scope&&(!r.leased||operator.workspace_kind==="leased")&&(!r.ownerOnly||operator.workspace_kind==="carrier")&&(!r.conditional||conditionalKeys.includes(r.key))).map(r=>assess(r,entries,today,history))}

export function auditIndex(entries,keys,start,end){if(!validDay(start)||!validDay(end)||start>end)throw new Error("Invalid audit period");const selected=new Set(keys);return entries.filter(e=>selected.has(e.requirement)&&e.uploaded&&(e.requirement!=="hos_archive"||!validDay(e.coverage_start)||!validDay(e.coverage_end)||(e.coverage_start<=end&&e.coverage_end>=start))).map(e=>({id:e.id,requirement:e.requirement,file_name:e.file_name,sha256:e.sha256,document_on:e.document_on||null,coverage_start:e.coverage_start||null,coverage_end:e.coverage_end||null,source:e.wallet_document_id?"existing_wallet":"compliance_original"}));}

// Canonical annual UCR source slots identify registration-year receipts,
// not the general permit category. Metadata does not verify the original.
export function ucrReceiptYear(row,operatorId){
 if(!row||row.operator_id!==operatorId||row.category!=='permit'||row.is_ready!==true)return null;
 const m=/^permit[.]ucr[.]([0-9]{4})$/.exec(row.slot_key||'');
 return m?m[1]:null;
}
export function existingUcrReceipts(wallet,operatorId){
 return (wallet||[]).filter(w=>ucrReceiptYear(w,operatorId)!==null)
 .sort((a,b)=>ucrReceiptYear(b,operatorId).localeCompare(ucrReceiptYear(a,operatorId))||Number(b.is_current===true)-Number(a.is_current===true)||String(b.issued_on||'').localeCompare(String(a.issued_on||'')));
}
