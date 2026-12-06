export const allFoldersHref = '/#rr-folder=all';
export const folderPageSize = 12;

// The fragment identifies a folder only within a signed-in RoadReady account.
// Positional keys can point at a different load after a sync or reorder.
export async function legacyFolderHref(accountId, legacyKey, loadNumber) {
  const reference = String(loadNumber || '').trim().toUpperCase();
  if (!accountId || !reference || !globalThis.crypto?.subtle) return allFoldersHref;
  try {
    const key = JSON.parse(legacyKey);
    if (!Array.isArray(key) || key.length !== 3 || key[0] !== 'business' || key[1] !== 'loads' ||
        typeof key[2] !== 'string' || !key[2].trim() || /^row-\d+$/.test(key[2])) return allFoldersHref;
    const bytes = new TextEncoder().encode(JSON.stringify([accountId, legacyKey, reference]));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return '/#rr-folder=' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return allFoldersHref;
  }
}

async function sessionId(client) {
  const {data, error} = await client.auth.getSession();
  if (error || !data?.session?.user?.id) throw Error('Sign in again.');
  return data.session.user.id;
}

export async function readLegacyPage(client, operatorId, accountId, page) {
  const uid = await sessionId(client);
  if (!operatorId || (accountId && uid !== accountId)) throw Error('Account changed.');
  const {data, error} = await client.rpc('rr_lease_owner_legacy_loads', {p_operator_id: operatorId})
    .order('delivery_date', {ascending: false, nullsFirst: false}).order('legacy_key')
    .range(page * folderPageSize, (page + 1) * folderPageSize);
  if (error || !Array.isArray(data)) throw Error('Earlier folders unavailable.');
  const rows = await Promise.all(data.slice(0, folderPageSize).map(async row => ({
    ...row, href: await legacyFolderHref(uid, row.legacy_key, row.load_number),
  })));
  if (await sessionId(client) !== uid) throw Error('Account changed.');
  return {rows, more: data.length > folderPageSize};
}
