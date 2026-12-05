import { isSyntheticEvent } from '../compliance/rawRodsChecks.js';

const dayEnd = 1440;

export function isRecordedDutyRow(row) {
  return Boolean(row && !row.voided && !row.deleted && !row.deletedAt && !row._synthetic && !isSyntheticEvent(row));
}

// Differences at interval boundaries give the number of owners of every minute,
// including time at the edges of the day. End times are exclusive.
function coverageChanges(rows) {
  const owners = new Int32Array(dayEnd + 1);
  for (const row of rows) {
    if (!isRecordedDutyRow(row)) continue;
    const { startMin, endMin } = row;
    if (!Number.isInteger(startMin) || !Number.isInteger(endMin) ||
        startMin < 0 || endMin > dayEnd || endMin <= startMin) return null;
    owners[startMin]++;
    owners[endMin]--;
  }
  return owners;
}

function time(minute) {
  if (minute === dayEnd) return 'midnight';
  const hour = Math.floor(minute / 60);
  return (hour % 12 || 12) + ':' + String(minute % 60).padStart(2, '0') + (hour < 12 ? ' AM' : ' PM');
}

const messages = {
  gap: 'would lose its duty status. Move the shared boundary or insert the status that belongs there.',
  unknown: 'was unrecorded. Use Insert to confirm the status for that time.',
  overlap: 'would have overlapping statuses. Choose a shared boundary inside the two events.',
};

// Insert authorizes only the driver's explicit interval. Moving existing times
// cannot assign a status to previously unknown minutes. Old unrelated gaps or
// overlaps may remain so drivers can edit a different, well-recorded boundary.
export function dutyCoverageError(beforeRows, afterRows, confirmedRange) {
  const before = coverageChanges(beforeRows), after = coverageChanges(afterRows);
  if (!before || !after) return 'Review the invalid recorded times before changing a duty boundary.';
  let oldOwners = 0, newOwners = 0, firstMinute = 0, firstIssue = '';
  for (let minute = 0; minute <= dayEnd; minute++) {
    oldOwners += before[minute];
    newOwners += after[minute];
    const confirmed = confirmedRange && minute >= confirmedRange.startMin && minute < confirmedRange.endMin;
    let issue = '';
    if (oldOwners && !newOwners) issue = 'gap';
    else if (newOwners > 1 && newOwners > oldOwners) issue = 'overlap';
    else if (!oldOwners && newOwners && !confirmed) issue = 'unknown';
    if (firstIssue && issue !== firstIssue) {
      return time(firstMinute) + '–' + time(minute) + ' ' + messages[firstIssue];
    }
    if (issue && !firstIssue) {
      firstMinute = minute;
      firstIssue = issue;
    }
  }
  return '';
}
