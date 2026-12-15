const metrics=['accountedCalls','pendingCalls','estimatedMicros','opened','recovered','systemRecoveries','patternsReviewed','tasksAdded','tasksConfirmed','receiptsApplied'];
const queues=['failedPdfs','retryingPdfs','reviewMail','reviewInvoices','openHealth','openOperations','uncheckedOperations'];
const count=x=>Number.isSafeInteger(x)&&x>=0;
const instant=x=>typeof x==='string'&&Number.isFinite(Date.parse(x));
function validDay(day){
  return typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&instant(day)&&new Date(day).toISOString().slice(0,10)===day;
}
function validReport(r){
  const s=r?.snapshot;
  return validDay(r?.day)&&instant(r.capturedAt)&&metrics.every(k=>count(r[k]))&&
    Array.isArray(r.frequent)&&r.frequent.length<=3&&r.frequent.every(x=>typeof x?.label==='string'&&x.label.trim()&&count(x.count)&&x.count>=2)&&
    !!s&&queues.every(k=>count(s[k]))&&(s.scanAt===null?
      s.loads===null&&s.checks===null&&s.limited===null:
      instant(s.scanAt)&&count(s.loads)&&count(s.checks)&&typeof s.limited==='boolean');
}
export function validDailyReview(data){
  return validReport(data?.today)&&(data.yesterday===null||(
    validReport(data.yesterday)&&Date.parse(data.today.day)-Date.parse(data.yesterday.day)===86400000));
}

// Rows describe overlapping queues. Adding them together would overcount failures.
export function reviewActions(report){
  const s=report.snapshot, actions=[];
  if(!s.scanAt||Date.parse(report.capturedAt)-Date.parse(s.scanAt)>45*60000||Date.parse(s.scanAt)>Date.parse(report.capturedAt))
    actions.push('The operations scan needs a refresh. Check coverage before relying on the counts.');
  if(s.limited)actions.push('The last scan had partial coverage. Check the remaining loads in Company Control.');
  if(s.openOperations)actions.push('Open alerts at the last scan ('+s.openOperations+'). Check the affected loads in Autonomous Operations.');
  if(s.uncheckedOperations)actions.push('Earlier alerts without fresh evidence ('+s.uncheckedOperations+'). Check their status before following up.');
  if(s.failedPdfs)actions.push('PDF checks failed ('+s.failedPdfs+'). Verify the originals in Incoming Rate Cons.');
  if(s.retryingPdfs)actions.push('PDFs awaiting retry ('+s.retryingPdfs+'). Check Learned intake before uploading again.');
  if(s.reviewMail)actions.push('Driver messages with uncertain or failed delivery ('+s.reviewMail+'). Verify sent mail before resending.');
  if(s.reviewInvoices)actions.push('Invoice jobs held for review ('+s.reviewInvoices+'). Check the packet and receipt in Invoice automation.');
  if(s.openHealth)actions.push('Open system issues ('+s.openHealth+'). Review the evidence in System health.');
  if(report.pendingCalls)actions.push('AI requests with unresolved usage ('+report.pendingCalls+'). Check the AI budget before retrying.');
  return actions;
}
