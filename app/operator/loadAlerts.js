const scope = '/operator';
const workerPath = '/operator-load-alerts-sw.js?v=offline1';
let registering;

export function pushAvailable() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function needsHomeScreen() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && !navigator.standalone && !window.matchMedia('(display-mode: standalone)').matches;
}

async function ownRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration(scope);
  return registration?.scope === new URL(scope, location.origin).href ? registration : null;
}

async function call(client, name, args = {}) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

async function currentSubscription() {
  const registration = await ownRegistration();
  return registration?.pushManager?.getSubscription();
}

export async function readPhoneAlertSettings(client, operatorId) {
  if (pushAvailable() && Notification.permission === 'granted') {
    const subscription = await currentSubscription();
    if (subscription) {
      const data = await call(client,'rr_driver_push_preferences',{p_operator:operatorId,p_endpoint:subscription.endpoint});
      if (typeof data?.loads !== 'boolean' || typeof data?.notices !== 'boolean') throw new Error('Phone alert settings are unavailable.');
      return data;
    }
  }
  return {loads:false,notices:false,detention:false};
}

export async function registerOperatorWorker() {
  if (!('serviceWorker' in navigator)) throw new Error('Offline app storage is unavailable in this browser.');
  if (navigator.onLine === false) {
    const current = await ownRegistration();
    if (current?.active) return current;
    throw new Error('Open My Loads online once to prepare it for offline use.');
  }
  if (registering) return registering;
  registering = registerCurrentWorker().catch(error => {registering = null;throw error;});
  return registering;
}

async function registerCurrentWorker() {
  // The same scoped worker supports saved app assets and existing phone alerts.
  // Registering it never requests notification permission.
  const registration = await navigator.serviceWorker.register(workerPath, {scope,updateViaCache:'none'});
  const scriptURL = new URL(workerPath, location.origin).href;
  const worker = [registration.installing,registration.waiting,registration.active].find(candidate => candidate?.scriptURL === scriptURL);
  if (!worker) throw new Error('Reopen My Loads and try enabling alerts again.');
  await new Promise((resolve,reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      worker.removeEventListener('statechange',check);
      if (error) reject(error); else resolve();
    };
    const check = () => {
      if (registration.active === worker && worker.state === 'activated') finish();
      else if (worker.state === 'redundant') finish(new Error('Try enabling alerts again.'));
    };
    const timer = setTimeout(() => finish(new Error('Reopen My Loads and try enabling alerts again.')),15000);
    worker.addEventListener('statechange',check);
    check();
  });
  return registration;
}

export async function enablePhoneAlerts(client, operatorId, channel) {
  // Keep the permission prompt within the driver's tap, before any asynchronous lookup.
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') return false;
  const registration = await registerOperatorWorker();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const key = await call(client,'rr_load_push_public_key');
    if (!key) throw new Error('Phone alerts are still starting. Try again shortly.');
    const raw = atob(key.replace(/-/g,'+').replace(/_/g,'/'));
    subscription = await registration.pushManager.subscribe({userVisibleOnly:true,
      applicationServerKey:Uint8Array.from(raw, ch => ch.charCodeAt(0))});
  }
  const rpc = channel === 'detention' ? 'rr_detention_push_subscribe' : channel === 'notices' ? 'rr_driver_notice_push_subscribe' : 'rr_load_push_subscribe';
  await call(client,rpc,{p_operator:operatorId,p_subscription:subscription.toJSON()});
  return true;
}

export async function disablePhoneAlerts(client, operatorId, channel) {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const args = {p_endpoint:subscription.endpoint};
  if (channel === 'detention') {
    await call(client,'rr_detention_push_unsubscribe',{p_operator:operatorId,...args});
  } else if (channel === 'notices') {
    await call(client,'rr_driver_notice_push_unsubscribe',{p_operator:operatorId,...args});
  } else {
    await call(client,'rr_load_push_unsubscribe',args);
  }
}

export async function forgetDriverPhoneAlerts(client) {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const mayRemove = await call(client,'rr_driver_push_forget_device',{p_endpoint:subscription.endpoint});
  if (mayRemove === true) await subscription.unsubscribe();
}

export function detentionFromUrl(url) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const operatorId = url.searchParams.get('detentionOperator');
  const loadId = url.searchParams.get('detentionLoad');
  const stopKey = url.searchParams.get('detentionStop');
  if (!uuid.test(operatorId) || !uuid.test(loadId) || !/^[0-9a-f]{32}-[1-9][0-9]*$/.test(stopKey)) return null;
  return {operatorId:operatorId.toLowerCase(), loadId:loadId.toLowerCase(), stopKey};
}

export function rememberDetentionForEmail(email) {
  try {
    const url = new URL(window.location.href);
    const target = detentionFromUrl(url);
    const key = 'rr-detention-signin';
    if (target) {
      window.localStorage.setItem(key, JSON.stringify({email:email.trim().toLowerCase(),target,at:Date.now()}));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch { /* Existing sign-in and the in-app reminders work without storage. */ }
}

export function restoreDetentionForEmail(email,url) {
  try {
    const key = 'rr-detention-signin';
    const saved = JSON.parse(window.localStorage.getItem(key));
    if (!saved || saved.email !== email?.trim().toLowerCase()) return;
    window.localStorage.removeItem(key);
    const age = Date.now() - saved.at;
    if (!Number.isFinite(age) || age < 0 || age >= 15*60*1000 || url.searchParams.has('detentionLoad')) return;
    const copy = new URL(url.href);
    copy.searchParams.set('detentionLoad',saved.target.loadId);
    copy.searchParams.set('detentionOperator',saved.target.operatorId);
    copy.searchParams.set('detentionStop',saved.target.stopKey);
    if (detentionFromUrl(copy)) {
      url.search = copy.search;
      window.history.replaceState(window.history.state,'',url);
    }
  } catch { /* Login does not depend on navigation state. */ }
}
