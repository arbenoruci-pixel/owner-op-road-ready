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
