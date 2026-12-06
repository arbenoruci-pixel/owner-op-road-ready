const changed = () => new Error('The logbook or its device changed. Review the day and tap Sign again.');

function sameDevice(a, b) {
  return !!a?.active && !!b?.active && !!a.uid && !!a.sid &&
    a.uid === b.uid && a.sid === b.sid && Number.isSafeInteger(a.generation) &&
    a.generation === b.generation && a.receive === b.receive;
}

// The worker only reviews. The mounted list owns the user's action and checks
// its book and current device again before the existing certification writer.
export async function reviewUnsignedSelection({
  state, days, batch, signal, currentBook, interactive, currentDevice, verifyDevice,
  prepare, environment, confirm, alert, commit, offerLocalReview = false,
}) {
  const device = currentDevice();
  const current = () => !signal.aborted && interactive() && currentBook() === state &&
    state.view === 'unsigned' && sameDevice(device, currentDevice());
  if (!current()) throw changed();

  let result;
  try {
    result = await prepare(state, days, {batch, signal});
  } catch (error) {
    if (!current()) throw changed();
    if (offerLocalReview) return {retryHere:current};
    throw error;
  }
  const valid = () => current() && environment(state) === result.environment;
  if (!valid() || !sameDevice(device, await verifyDevice()) || !valid()) throw changed();
  if (result.blockMessage) {
    alert(result.blockMessage);
    return;
  }
  if (result.confirmMessage) {
    if (!confirm(result.confirmMessage)) return;
    // A native confirmation may have been open longer than a device check.
    if (!valid() || !sameDevice(device, await verifyDevice())) throw changed();
  }
  if (!valid()) throw changed();
  commit(valid);
}
