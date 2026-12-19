import {operatorShellMessage} from './operatorOfflineShell.js';

const reloadKey = 'rr-operator-release-reload';
const authParams = ['code', 'token_hash', 'access_token', 'refresh_token', 'error', 'error_description'];

function signInReturn(url) {
  const { pathname, searchParams, hash } = new URL(url);
  const fragment = new URLSearchParams(hash.slice(1));
  return pathname.replace(/\/$/, '') === '/operator/confirm' ||
    authParams.some(name => searchParams.has(name) || fragment.has(name));
}

// In-memory writes and the durable queue share one reload barrier. Rows in
// review are already saved. They do not need an open tab to survive a reload.
const activeQueues = new Set();
let writes = 0;
function settled() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rr-pod-upload-settled'));
}
export async function trackOperatorWrite(request) {
  writes++;
  try { return await request; }
  finally { writes--; settled(); }
}
export const trackPodUpload = trackOperatorWrite;

// Only runnable work or a transfer in progress needs this version of the
// app. A chain behind a saved review is durable and cannot advance by polling.
// Missing dependencies still need a replay to turn them into visible alerts.
export function hasRunnableSteps(entries) {
  const states = new Map(entries.map(row => [row.requestId, row.state]));
  return entries.some(row => row.state === 'sending' || (row.state === 'pending' &&
    ((row.dependencies || []).some(id => !states.has(id)) ||
     (row.dependencies || []).every(id => states.get(id) === 'confirmed'))));
}

function syncing(queue) {
  const state = queue.snapshot();
  return !state.ready || state.busy || hasRunnableSteps(state.entries);
}
export function guardOperatorQueue(queue) {
  activeQueues.add(queue);
  let held = syncing(queue);
  const unsubscribe = queue.subscribe(() => {
    const next = syncing(queue);
    if (held && !next) queueMicrotask(settled);
    held = next;
  });
  return () => {
    unsubscribe();
    activeQueues.delete(queue);
    queueMicrotask(settled);
  };
}

function controlValue(field) {
  if (field.type === 'checkbox' || field.type === 'radio') return field.checked;
  return field.isContentEditable ? field.textContent : field.value;
}

export function watchOperatorBuild(win, doc, build, report) {
  const navigation = win.performance?.getEntriesByType?.('navigation')[0];
  if (!build || signInReturn(win.location.href) || (navigation && signInReturn(navigation.name))) {
    return { stop() {} };
  }

  const lifetime = new AbortController();
  const initial = new WeakMap();
  const edited = new Set();
  const actions = new Set();
  let latest = null;
  let request = null, verifiedAt = 0, prepared = null;
  let parked = false, backgroundRequest = false;
  let channel, hiddenTimer;
  let reloading = false;
  let lastNotice;
  let observer;

  function hasWork() {
    if (writes || [...activeQueues].some(syncing) || doc.querySelector('[data-operator-update-pending="true"], [aria-busy="true"], [role="dialog"], dialog[open], video')) return true;
    if (Array.from(doc.querySelectorAll('input, textarea')).some(field => {
      if (field.type === 'file') return field.files?.length;
      if (field.closest('[data-operator-update-pending]')) return false;
      // The browser can restore or autofill entries before React subscribes.
      return ['email','password'].includes(field.type) && field.value ||
        ['text','search','tel','url','number','textarea'].includes(field.type) && field.value !== field.defaultValue;
    })) return true;
    for (const field of edited) {
      if (!field.isConnected || controlValue(field) === initial.get(field)) edited.delete(field);
      else return true;
    }
    for (const button of actions) {
      if (!button.isConnected) actions.delete(button);
      else if (button.disabled) return true;
    }
    return false;
  }

  function setNotice(notice) {
    if (lastNotice !== notice) {
      lastNotice = notice;
      report(notice);
    }
  }

  function interact(event) {
    const target = event.target;
    if (!target?.closest || target.closest('[data-operator-update-control]')) return;
    const button = event.submitter || target.closest('button');
    if (button) actions.add(button);
    if (target.matches('input,textarea,select,[contenteditable="true"]') &&
        !target.closest('[data-operator-update-pending]') &&
        // The workspace selector and date filters navigate between views.
        (target.tagName !== 'SELECT' || target.form || target.closest('[role="dialog"]'))) {
      if (event.type === 'input' || event.type === 'change') {
        if (!initial.has(target)) {
          const defaultValue = ['checkbox','radio'].includes(target.type) ? target.defaultChecked : target.defaultValue;
          initial.set(target, defaultValue);
        }
        edited.add(target);
      } else if (!initial.has(target)) initial.set(target, controlValue(target));
    }
    if (latest) queueMicrotask(applyWhenSafe);
  }

  // Timers may run while hidden, or may be suspended until the next resume.
  // A page in the back-forward cache must not navigate.
  function available() {
    return !lifetime.signal.aborted && !reloading && !parked && !doc.prerendering &&
      win.navigator.onLine !== false && !signInReturn(win.location.href) &&
      new URL(win.location.href).pathname.replace(/\/$/, '') === '/operator';
  }

  function applyWhenSafe() {
    if (!latest || !available()) return;
    if (hasWork()) { setNotice('busy'); return; }
    if (request) return;
    // A scan, sleep or an offline period can outlive a release or rollback.
    if (Date.now() - verifiedAt > 30000) { void check(); return; }
    setNotice(null);
    const record = {from:build, to:latest, time:Date.now()};
    function recent(previous) {
      return previous?.from === build && previous.to === latest && record.time - previous.time < 600000;
    }
    try {
      if (recent(JSON.parse(win.sessionStorage.getItem(reloadKey) || 'null'))) return;
      win.sessionStorage.setItem(reloadKey, JSON.stringify(record));
    } catch {
      try {
        if (!win.history || recent(win.history.state?.[reloadKey])) return;
        win.history.replaceState({...win.history.state, [reloadKey]:record}, '');
      } catch { return; }
    }
    reloading = true;
    win.location.reload();
  }

  function cancelCheck() {
    request?.abort();
    request = null;
    verifiedAt = 0;
  }

  async function check() {
    if (request || !available()) return;
    const current = new AbortController();
    request = current;
    backgroundRequest = doc.visibilityState === 'hidden';
    const deadline = win.setTimeout(() => current.abort(), 8000);
    let verified = false;
    try {
      const response = await win.fetch('/app-version.json?operator=' + Date.now(), {
        cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', signal:current.signal,
      });
      if (!response.ok) return;
      const metadata = await response.json();
      if (current.signal.aborted || request !== current || typeof metadata?.build !== 'string' ||
          !/^[\w.-]{1,200}$/.test(metadata.build)) return;
      const next = metadata.build === build ? null : metadata.build;
      if (next && next !== latest) {
        try { channel?.postMessage(next); } catch { /* Another tab closed. */ }
      }
      latest = next;
      if (!latest) { observer?.disconnect(); setNotice(null); return; }
      if (!observer) observer = new win.MutationObserver(applyWhenSafe);
      observer.observe(doc.body, {subtree:true, childList:true, attributes:true, attributeFilter:['disabled','aria-busy','data-operator-update-pending','open','value','checked']});
      // Use only the MyLoad worker. It verifies the build before caching the
      // public shell so slow navigation can fall back to the new version.
      const worker = win.navigator.serviceWorker?.controller;
      if (worker && new URL(worker.scriptURL).pathname === '/operator-load-alerts-sw.js' && prepared !== latest) {
        if (hasWork()) setNotice('busy');
        try {
          const status = await operatorShellMessage(worker, {type:'RR_OPERATOR_PREPARE_OFFLINE',build:latest,assets:[]}, 6500);
          if (status?.ready && status.build === latest) prepared = latest;
        } catch { /* An unavailable offline cache must not block a normal online update. */ }
      }
      verified = true;
    } catch { /* Keep the current workspace on a network error or an interrupted check. */ }
    finally {
      win.clearTimeout(deadline);
      if (request === current) {
        request = null;
        verifiedAt = verified && !current.signal.aborted ? Date.now() : 0;
        if (verifiedAt) applyWhenSafe();
      }
    }
  }

  function park() {
    parked = true;
    win.clearTimeout(hiddenTimer);
    cancelCheck();
  }
  function resume() {
    parked = false;
    if (request && backgroundRequest && doc.visibilityState === 'visible') cancelCheck();
    win.clearTimeout(hiddenTimer);
    void check();
  }
  function visibility() {
    win.clearTimeout(hiddenTimer);
    if (doc.visibilityState === 'visible') {
      resume();
    } else {
      // Allow pagehide/freeze and upload handlers to run before doing work.
      hiddenTimer = win.setTimeout(check, 1500);
    }
  }
  function onWorkerMessage(event) {
    if (['RR_LOAD_ASSIGNED','RR_DRIVER_NOTICE','RR_DETENTION_REMINDER'].includes(event.data?.type)) void check();
  }

  // An active MyLoad window can wake a running background window. Verify
  // every hint against the server instead of trusting a message as a release.
  try {
    if (win.BroadcastChannel) {
      channel = new win.BroadcastChannel('rr-operator-build');
      channel.onmessage = event => {
        if (typeof event.data === 'string' && event.data !== latest && event.data !== build) void check();
      };
    }
  } catch { /* Normal polling also works in private browsing. */ }
  const events = ['pointerdown','keydown','focusin','click','input','change','submit','drop'];
  events.forEach(type => doc.addEventListener(type, interact, true));
  const listeners = [
    [doc,'visibilitychange',visibility], [doc,'freeze',park], [doc,'resume',resume],
    [win,'pagehide',park], [win,'pageshow',resume], [win,'focus',check],
    [win,'online',check], [win,'offline',cancelCheck], [win,'rr-pod-upload-settled',applyWhenSafe],
    [win.navigator.serviceWorker,'controllerchange',check], [win.navigator.serviceWorker,'message',onWorkerMessage],
  ];
  for (const [target,type,fn] of listeners) target?.addEventListener?.(type,fn);
  const poll = win.setInterval(check, 60000);
  void check();

  return {
    stop() {
      lifetime.abort();
      cancelCheck();
      win.clearTimeout(hiddenTimer);
      win.clearInterval(poll);
      channel?.close();
      observer?.disconnect();
      events.forEach(type => doc.removeEventListener(type, interact, true));
      for (const [target,type,fn] of listeners) target?.removeEventListener?.(type,fn);
    },
  };
}
