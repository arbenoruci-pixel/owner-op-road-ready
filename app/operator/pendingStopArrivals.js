// Store one first tap per authenticated driver, workspace, load and stop. No location or contact data.
export function arrivalQueue({userId, operatorId, client, storage, online, now = () => new Date()}) {
  const prefix = 'rr:pending-arrivals:' + encodeURIComponent(userId) + ':' + encodeURIComponent(operatorId) + ':';
  const lookup = (loadId, stopKey) => prefix + encodeURIComponent(loadId) + ':' + encodeURIComponent(stopKey);
  const listeners = new Set();
  const running = new Map();
  let entries = {};
  let active = false;

  function update(key, entry) {
    entries = {...entries};
    if (entry) entries[key] = entry;
    else delete entries[key];
    for (const notify of listeners) notify();
  }

  function read(key) {
    try {
      const entry = JSON.parse(storage().getItem(key));
      if (entry?.userId === userId && entry.operatorId === operatorId && typeof entry.loadId === 'string' &&
          typeof entry.stopKey === 'string' && key === lookup(entry.loadId, entry.stopKey) && Number.isFinite(Date.parse(entry.reportedAt)) &&
          ['local', 'checking', 'review'].includes(entry.state)) return {...entry, durable:true};
    } catch { /* Missing or restricted local storage. */ }
    return null;
  }

  function save(entry) {
    const key = lookup(entry.loadId, entry.stopKey);
    const {durable, ...record} = entry;
    try {
      storage().setItem(key, JSON.stringify(record));
      update(key, {...entry, durable:true});
    } catch {
      update(key, {...entry, durable:false});
    }
    return entries[key];
  }

  function clear(key) {
    try { storage().removeItem(key); } catch { /* A future replay will reconcile against the server. */ }
  }

  function restore() {
    try {
      const local = storage();
      for (let i = 0; i < local.length; i++) {
        const key = local.key(i);
        if (!key?.startsWith(prefix) || entries[key]?.state === 'confirmed' || entries[key]?.durable === false) continue;
        const entry = read(key);
        if (entry && JSON.stringify(entry) !== JSON.stringify(entries[key])) update(key, entry);
      }
      for (const [key, entry] of Object.entries(entries)) {
        if (entry.state === 'review' && entry.durable && !local.getItem(key)) update(key, null);
      }
    } catch { /* In-memory receipts still work while this page is open. */ }
  }

  function confirmed(key, result) {
    clear(key);
    update(key, {state:'confirmed', ...result});
  }

  async function sync(entry, firstTap) {
    const key = lookup(entry.loadId, entry.stopKey);
    if (!active || !online() || !['local','checking'].includes(entry.state)) return;
    const {data:auth, error:authError} = await client.auth.getSession();
    if (!active || authError || auth?.session?.user?.id !== userId) return;
    if (!firstTap) {
      const {data:route, error} = await client.rpc('rr_lease_driver_route', {p_load_id:entry.loadId});
      if (!active || error || !Array.isArray(route)) return;
      const stop = route.find(s => s.key === entry.stopKey);
      if (stop?.arrivedAt) { confirmed(key, {arrivedAt:stop.arrivedAt, officeNotice:stop.officeNotice, brokerArrivalNotice:stop.brokerArrivalNotice, facilityArrivalNotice:stop.facilityArrivalNotice}); return; }
      if (!stop || stop.doneAt || stop.pods?.length || stop.arrivalEnabled === false || stop.arrivalNeedsReview) {
        save({...entry, state:'review', reason:'The stop changed or closed. Confirm your arrival with dispatch.'});
        return;
      }
      if (!stop.arrivalTimeEnabled) return;
    }
    if (!active) return;
    const pending = save({...entry, state:'checking'});
    const method = entry.autoBrokerArrival === true ? 'rr_driver_stop_arrive_notify' : 'rr_lease_driver_stop_arrive_at';
    const {data, error} = await client.rpc(method, {
      p_load_id:entry.loadId, p_stop_key:entry.stopKey, p_reported_at:entry.reportedAt,
    });
    if (!active) return;
    if (data?.arrivedAt && !error) { confirmed(key, data); return; }
    if (['22023','42501','P0001'].includes(error?.code)) {
      save({...pending, state:'review', reason:'The office needs to verify the saved time or stop. Contact dispatch.'});
    }
    // A transport failure may occur after the server commits. Reconcile before resubmitting.
  }

  function synchronize(entry, firstTap = false) {
    if (!active || !online()) return Promise.resolve();
    const key = lookup(entry.loadId, entry.stopKey);
    if (!running.has(key)) {
      const job = sync(entry, firstTap).catch(() => {}).finally(() => running.delete(key));
      running.set(key, job);
    }
    return running.get(key);
  }

  function retry() {
    restore();
    return Promise.all(Object.values(entries).filter(e => ['local','checking'].includes(e.state)).map(e => synchronize(e)));
  }

  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot:() => entries, lookup,
    start() { active = true; void retry(); },
    stop() { active = false; },
    retry,
    capture(loadId, stopKey, autoBrokerArrival = false) {
      const key = lookup(loadId, stopKey);
      const previous = entries[key] || read(key);
      if (previous?.state === 'confirmed') return previous;
      const entry = previous || save({userId, operatorId, loadId, stopKey, autoBrokerArrival, reportedAt:now().toISOString(), state:'local'});
      if (previous && !entries[key]) update(key, previous);
      if (entry.state !== 'review') void synchronize(entry, !previous);
      return entry;
    },
    dismiss(key) { if (entries[key]?.state === 'review') { clear(key); update(key, null); } },
  };
}
