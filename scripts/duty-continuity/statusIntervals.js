// Presentation only. Each entry retains its own identity, evidence and edit action.
// Never infer coverage, change record order or turn an overlap into a clean interval.
const statuses = new Set(['OFF', 'SB', 'D', 'ON']);
const valid = row => row?.id && statuses.has(row.status) &&
  Number.isInteger(row.startMin) && Number.isInteger(row.endMin) &&
  row.startMin >= 0 && row.startMin < row.endMin && row.endMin <= 1440;
const mode = row => String(row.specialMode || row.special_mode || 'none').toLowerCase();

export function statusIntervals(events = []) {
  const groups = [];
  for (const event of events) {
    const group = groups.at(-1), previous = group?.at(-1);
    if (valid(previous) && valid(event) && !previous.isLive &&
        previous.status === event.status && previous.endMin === event.startMin &&
        mode(previous) === mode(event) && !group.some(row =>
          row.id === event.id || (row.driverId && event.driverId && row.driverId !== event.driverId) ||
          (row.day && event.day && row.day !== event.day))) {
      group.push(event);
    } else {
      groups.push([event]);
    }
  }
  return groups;
}
