import {registerOperatorWorker} from './loadAlerts.js';

let preparedModules;
async function prepareOperatorModules(){
  if(typeof window==='undefined')return;
  if(!preparedModules)preparedModules=Promise.all([
    import('./DriverPay.jsx'),import('./OwnPay.jsx'),import('./OperatorWallet.jsx'),import('./Step3Truck.jsx'),
    import('./LegacyHistory.jsx'),import('roadready-pod-scanner'),import('pdf-lib'),import('pdfjs-dist/build/pdf.mjs'),
  ]).catch(error=>{preparedModules=null;throw error;});
  await preparedModules;
  void import('./docAligner.js').then(module=>module.prepareDocAlignerAssets()).catch(()=>{});
}

function shellAsset(value,origin) {
  try {
    const url = new URL(value,origin);
    if (url.origin !== origin || !/^\/_next\/static\/(?:chunks|media)\/.+\.(?:js|css|woff2?|ttf|otf|png|svg)$/i.test(url.pathname)) return null;
    if ([...url.searchParams].some(([name,value]) => name !== 'dpl' || !/^[a-z0-9_-]{1,150}$/i.test(value))) return null;
    return url.href;
  } catch {return null;}
}

export function operatorShellAssets(win = window) {
  const found = new Set();
  for (const entry of win.performance?.getEntriesByType?.('resource') || []) {
    const url = shellAsset(entry.name,win.location.origin);if (url) found.add(url);
  }
  for (const element of win.document.querySelectorAll('script[src],link[rel="stylesheet"][href],link[rel="preload"][href]')) {
    const url = shellAsset(element.src || element.href,win.location.origin);if (url) found.add(url);
  }
  return [...found];
}

export function operatorShellMessage(worker, message, timeoutMs = 20000) {
  return new Promise((resolve,reject) => {
    const channel = new MessageChannel();
    const finish = (error,value) => {clearTimeout(timer);channel.port1.close();if (error) reject(error);else resolve(value);};
    const timer = setTimeout(() => finish(new Error('Offline app preparation is still pending.')),timeoutMs);
    channel.port1.onmessage = event => event.data?.ok ? finish(null,event.data) : finish(new Error(event.data?.error || 'Offline app preparation failed.'));
    try {worker.postMessage(message,[channel.port2]);}catch(error){finish(error);}
  });
}

export function watchOperatorOfflineShell({build,onStatus=()=>{},win=window,doc=win.document} = {}) {
  let active = true, working = false, timer, observer, registration, previousKey = '';
  const report = value => {if (active) onStatus(value);};
  async function refresh() {
    if (!active || working || doc.visibilityState === 'hidden' || !build) return;
    working = true;
    try {
      registration = await registerOperatorWorker();
      const worker = registration.active;
      if (!worker) throw new Error('The offline app is still preparing.');
      if(win.navigator.onLine!==false)await prepareOperatorModules();
      const assets = operatorShellAssets(win), key = assets.join('\n');
      const status = await operatorShellMessage(worker,{type:'RR_OPERATOR_OFFLINE_STATUS',build},5000);
      if (status.ready && (key === previousKey || win.navigator.onLine === false)) {
        report({...status,state:'ready'});return;
      }
      if (win.navigator.onLine === false) {
        report({...status,state:'unavailable',reason:'Connect once to finish saving the app.'});return;
      }
      report({...status,state:status.ready?'ready':'preparing'});
      const result = await operatorShellMessage(worker,{type:'RR_OPERATOR_PREPARE_OFFLINE',build,assets});
      previousKey = key;
      report({...result,state:result.ready?'ready':'unavailable'});
    } catch (error) {report({state:'unavailable',ready:false,reason:error.message || 'Could not prepare offline app storage.'});}
    finally {working = false;}
  }
  const queue = () => {
    if (!active || doc.visibilityState === 'hidden') return;
    win.clearTimeout(timer);timer = win.setTimeout(refresh,3000);
  };
  const resources = entries => {
    if (entries.getEntries().some(entry => shellAsset(entry.name,win.location.origin))) queue();
  };
  if (win.PerformanceObserver) {
    try {observer = new win.PerformanceObserver(resources);observer.observe({type:'resource'});}catch{}
  }
  win.addEventListener('online',queue);
  doc.addEventListener('visibilitychange',queue);
  win.navigator.serviceWorker?.addEventListener('controllerchange',queue);
  // Prepare after the first paint without delaying the driver's workspace.
  timer = win.setTimeout(refresh,750);
  return {refresh,stop() {
    active = false;win.clearTimeout(timer);observer?.disconnect();
    win.removeEventListener('online',queue);doc.removeEventListener('visibilitychange',queue);
    win.navigator.serviceWorker?.removeEventListener('controllerchange',queue);
  }};
}
