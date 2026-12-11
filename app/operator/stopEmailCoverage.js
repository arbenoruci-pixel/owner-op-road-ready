// A returned older submission must not supersede a later accepted resend.
// Every file needs its own latest report; one accepted page cannot clear a
// returned different page. Provider acceptance remains distinct from receipt.
export function stopEmailCoverage(documentIds,reports){
  const wanted=new Set(documentIds),latest=new Map();
  for(const report of reports||[]){
    if(!report?.id||!Array.isArray(report.documentIds)||!Number.isFinite(Date.parse(report.submittedAt)))continue;
    for(const id of report.documentIds){
      if(!wanted.has(id))continue;
      const previous=latest.get(id);
      if(!previous||Date.parse(report.submittedAt)>Date.parse(previous.submittedAt)||
        report.id===previous.id)latest.set(id,report);
    }
  }
  const returned=[...latest].filter(([,r])=>r.returnedAt&&!r.brokerReceivedAt).map(([id])=>id);
  const accepted=[...latest].filter(([,r])=>!r.returnedAt||r.brokerReceivedAt).map(([id])=>id);
  return {returned,accepted,complete:wanted.size>0&&accepted.length===wanted.size,
    receiptAt:[...latest.values()].map(r=>r.submittedAt).sort().at(-1)||null};
}
