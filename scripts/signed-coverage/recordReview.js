import {signedGapDetail} from '../../modules/smart-import/officerSimulation.js';

// Log Check has one current issue per gap. DOT Check groups the same gaps
// into one repair action. Keep that action and count a matching interval once.
export function withSignedRecordReview(day, currentIssues, signedFindings) {
  const record = signedFindings.find(finding => finding.code === 'records' && finding.date === day);
  if (!record) return currentIssues;
  const remaining = new Set(record.gaps);
  const merged = currentIssues.map(issue => {
    const grouped = issue.missingBlocks;
    const blocks = grouped || (issue.code?.startsWith('missing_recorded_interval_') ? [issue] : []);
    const shared = record.gaps.filter(gap => blocks.some(block =>
      block.startMin === gap.startMin && block.endMin === gap.endMin));
    if (!shared.length) return issue;
    for (const gap of shared) remaining.delete(gap);
    const label = grouped ? 'Also missing in signed log: ' + signedGapDetail(shared,record.zone) : 'Signed and current logs';
    return {...issue, detail:issue.detail + ' · ' + label};
  });
  if (record.gaps.length && !remaining.size) return merged;
  const detail = remaining.size === record.gaps.length ? record.detail : signedGapDetail([...remaining],record.zone);
  merged.push({
    id:record.id, day, code:'signed_record_review', severity:'review',
    title:record.title, detail, actionLabel:'Compare', fixAction:'SHOW_SIGNED_RECORD',
  });
  return merged;
}
