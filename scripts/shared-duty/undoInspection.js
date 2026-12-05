// An auto pre-trip's end is a mirror of its ON row. Keep the driver's actual
// acknowledgment, checklist, completion time and signature intact during Undo.
export function inspectionsAfterBoundaryUndo(current, previous) {
  const original = current.inspectionByDay || {};
  let inspections = original;
  for (const [day, inspection] of Object.entries(original)) {
    if (inspection?.source !== 'auto_on_duty_pretrip_event') continue;
    const entry = current.logbookEditHistoryByDay?.[day]?.at(-1);
    if (entry?.source !== 'shared_duty_boundary' || entry.driverId !== previous.activeDriverId) continue;
    const id = inspection.sourceEventId;
    if (!entry.changedIds?.includes(id) || previous.eventsByDay?.[day] === current.eventsByDay?.[day]) continue;
    const find = rows => rows?.find(row => row.id === id && !row.voided && !row.deleted && !row.deletedAt);
    const now = find(current.eventsByDay?.[day]), restored = find(previous.eventsByDay?.[day]);
    const before = find(entry.beforeEvents), after = find(entry.afterEvents);
    if (!before || !after || !now || !restored || before.endMin === after.endMin ||
        [before, after, now, restored].some(row => row.status !== 'ON' || row.startMin !== inspection.sourceStartMin) ||
        inspection.sourceEndMin !== after.endMin || now.endMin !== after.endMin || restored.endMin !== before.endMin) continue;
    if (inspections === original) inspections = {...original};
    inspections[day] = {...inspection, sourceEndMin: restored.endMin};
  }
  return inspections;
}
