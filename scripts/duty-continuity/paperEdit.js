// The driver's visible Start, End and Status fields are the correction.
// Recheck the original book and row set on Save. An ordinary live tick may
// advance one endpoint while the sheet is open, but no other change is safe.
export function samePaperSnapshot(rows, expectedRows, id, liveId) {
  if (!Array.isArray(expectedRows) || rows.length!==expectedRows.length) return false;
  return rows.every((row,i)=>{
    const old=expectedRows[i];
    if (row?.id===liveId && liveId && old?.id===liveId && row.endMin>=old.endMin) {
      return JSON.stringify({...row,endMin:old.endMin})===JSON.stringify(old);
    }
    return JSON.stringify(row)===JSON.stringify(old);
  }) && rows.some(row=>row?.id===id);
}

// Gaps on a paper log need review, but a correction can be saved in stages.
// No minute outside the selected interval is invented to fill the day.
export function paperCoveragePreview(before, after, selected, isRecorded) {
  const coverage=rows=>{
    const count=new Uint16Array(1440);
    for (const row of rows.filter(isRecorded)) {
      if (!Number.isInteger(row.startMin) || !Number.isInteger(row.endMin) ||
          row.startMin<0 || row.startMin>=row.endMin || row.endMin>1440) return null;
      for(let minute=row.startMin;minute<row.endMin;minute++) count[minute]++;
    }
    return count;
  };
  const from=coverage(before),to=coverage(after);
  if (!from || !to) return {error:'Check the start and end times.'};
  const changes=[];
  for (let minute=0;minute<1440;minute++) {
    if (to[minute]>1 && to[minute]>from[minute]) return {error:'Two statuses cannot cover the same minute.'};
    if (Boolean(from[minute])===Boolean(to[minute])) continue;
    const kind=to[minute]?'assigned':'unrecorded';
    if (to[minute] && (minute<selected.startMin || minute>=selected.endMin))
      return {error:'The preview changed time outside this entry. Reopen Edit.'};
    const last=changes.at(-1);
    if (last?.kind===kind && last.endMin===minute) last.endMin++;
    else changes.push({startMin:minute,endMin:minute+1,kind});
  }
  return {changes};
}
