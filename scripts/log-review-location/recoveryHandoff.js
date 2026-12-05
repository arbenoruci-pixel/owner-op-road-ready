// Read back the original editor's own snapshot. A failed background save is
// indistinguishable from a finished flush until the durable copy is compared.
export async function verifyRecoveryHandoff({currentState, flush, readSaved, equal}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!currentState()) return false;
    await flush();
    const saved = await readSaved();
    const live = currentState();
    if (live && saved && equal(saved, live)) return true;
  }
  return false;
}

export function syncReturnIssue(book) {
  if (!book) return 'Logbook-u po hapet. Prit pak dhe provo përsëri.';
  if ((book.activeDriverId || book.teamDrivers?.[0]?.id || 'driver_primary') !== 'driver_primary')
    return 'Zgjidhe shoferin kryesor në logbook dhe provo përsëri.';
  if (book.view==='driveMode' || book.currentStatus==='D' || book.manualDrivingSession?.active || book.gpsTrip?.status==='active')
    return 'Ka vozitje aktive. Kthehu te korrigjimet pasi të parkosh dhe ta përfundosh vozitjen.';
  if (book.view==='dot' || book.dotPreparationReturn || book.sheet || book.selectMode)
    return 'Përfundo kontrollin ose editimin e hapur në logbook dhe provo përsëri.';
  return '';
}
