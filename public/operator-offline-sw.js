/* Public MyLoad shell only. Private records and originals use account-scoped storage. */
const OPERATOR_SHELL_DB = 'rr-operator-public-shell-v1';
const OPERATOR_SHELL_LIMIT = 48 * 1024 * 1024;
const OPERATOR_ASSET_LIMIT = 8 * 1024 * 1024;
const OPERATOR_ASSET_COUNT = 180;
let operatorDatabase;
let operatorPreparationQueue = Promise.resolve();

function operatorPage(url, canonical = false) {
  try {
    const parsed = new URL(url, self.location.origin);
    return parsed.origin === self.location.origin && ['/operator','/operator/'].includes(parsed.pathname) &&
      (!canonical || (!parsed.search && !parsed.hash));
  } catch { return false; }
}

function operatorAsset(url) {
  try {
    const parsed = new URL(url, self.location.origin);
    if (parsed.origin !== self.location.origin || parsed.username || parsed.password || parsed.hash ||
        !/^\/_next\/static\/(?:chunks|media)\/[a-z0-9_./-]+\.(?:js|css|woff2?|ttf|otf|png|svg)$/i.test(parsed.pathname)) return null;
    // Vercel's deployment hint does not change content-hashed asset bytes.
    if ([...parsed.searchParams].some(([name,value]) => name !== 'dpl' || !/^[a-z0-9_-]{1,150}$/i.test(value))) return null;
    return new URL(parsed.pathname, parsed.origin).href;
  } catch { return null; }
}

function operatorOpenDatabase() {
  if (operatorDatabase) return operatorDatabase;
  operatorDatabase = new Promise((resolve,reject) => {
    let settled = false;
    const request = indexedDB.open(OPERATOR_SHELL_DB, 1);
    const timer = setTimeout(() => finish(new Error('Phone app storage did not open.')), 3000);
    function finish(error,db) {
      if (settled) {db?.close();return;}
      settled = true;clearTimeout(timer);
      if (error) {operatorDatabase = null;reject(error);} else resolve(db);
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries',{keyPath:'key'});
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta',{keyPath:'key'});
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {db.close();operatorDatabase = null;};
      finish(null,db);
    };
    request.onerror = () => finish(request.error || new Error('Phone app storage is unavailable.'));
  });
  return operatorDatabase;
}

async function operatorTransaction(names, mode, action) {
  const db = await operatorOpenDatabase();
  return new Promise((resolve,reject) => {
    let value, failure;
    const tx = db.transaction(names, mode);
    const timer = setTimeout(() => {failure = new Error('Phone app storage timed out.');try {tx.abort();}catch{}reject(failure);},5000);
    tx.oncomplete = () => {clearTimeout(timer);resolve(value);};
    tx.onerror = tx.onabort = () => {clearTimeout(timer);reject(failure || tx.error || new Error('Phone app storage failed.'));};
    try {action(tx, next => {value = next;});} catch (error) {failure = error;try {tx.abort();}catch{}clearTimeout(timer);reject(error);}
  });
}

const operatorRead = (store,key) => operatorTransaction([store],'readonly',(tx,done) => {
  const request = tx.objectStore(store).get(key);request.onsuccess = () => done(request.result || null);
});

async function operatorEntry(response, key, maxBytes = OPERATOR_ASSET_LIMIT) {
  if (response.status !== 200 || response.type === 'opaque' || response.redirected || response.headers.has('content-range')) throw new Error('App asset unavailable.');
  const size = Number(response.headers.get('content-length'));
  if (size > maxBytes) throw new Error('App asset exceeds phone storage limit.');
  const body = await response.blob();
  if (body.size < 1 || body.size > maxBytes) throw new Error('App asset exceeds phone storage limit.');
  const headers = ['content-type','etag','content-language','content-security-policy','referrer-policy',
    'permissions-policy','cross-origin-opener-policy','cross-origin-embedder-policy','cross-origin-resource-policy',
    'x-content-type-options'].flatMap(name => response.headers.has(name) ? [[name,response.headers.get(name)]] : []);
  return {key,body,headers,byteSize:body.size,savedAt:Date.now()};
}

function operatorResponse(entry, offline = false) {
  const headers = new Headers(entry.headers);
  if (offline) {headers.set('X-MyLoad-Offline','1');headers.set('Cache-Control','no-store');}
  return new Response(entry.body,{status:200,headers});
}

async function operatorFetch(url, options = {}, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),timeout);
  try {return await fetch(url,{...options,signal:controller.signal});}
  finally {clearTimeout(timer);}
}

function operatorAssetResponse(url, response) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
  const extension = new URL(url).pathname.split('.').at(-1);
  const valid = extension === 'js' ? /^(?:text|application)\/(?:javascript|ecmascript)$/.test(type) :
    extension === 'css' ? type === 'text/css' : ['png','svg'].includes(extension) ? type.startsWith('image/') :
      type.startsWith('font/') || /^(?:application\/(?:font-woff|x-font-ttf|x-font-opentype|vnd\.ms-fontobject|octet-stream))$/.test(type);
  return valid && response.status === 200 && !response.redirected && response.type !== 'opaque' && !response.headers.has('content-range');
}

async function operatorSaveAsset(url, response) {
  if (!operatorAssetResponse(url,response)) throw new Error('An app asset returned the wrong file type or an incomplete response.');
  const entry = await operatorEntry(response,url);
  await operatorTransaction(['entries'],'readwrite',tx => tx.objectStore('entries').put(entry));
  return entry;
}

async function operatorStatus(build) {
  const current = await operatorRead('meta','current');
  if (!current || (build && current.build !== build)) return {ready:false,build:current?.build || null};
  const keys = [current.shellKey,...current.assets];
  const found = await operatorTransaction(['entries'],'readonly',(tx,done) => {
    let remaining = keys.length, all = true;
    for (const key of keys) {
      const request = tx.objectStore('entries').get(key);
      request.onsuccess = () => {all = all && Boolean(request.result?.body?.size);if (--remaining === 0) done(all);};
    }
  });
  return {ready:found,build:current.build,preparedAt:current.preparedAt,assets:current.assets.length};
}

function operatorHtmlAssets(html) {
  const assets = new Set();
  for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
    const value = operatorAsset(match[1].replaceAll('&amp;','&'));
    if (value) assets.add(value);
  }
  return [...assets];
}

async function operatorVersion() {
  const response = await operatorFetch(new URL('/app-version.json',self.location.origin).href,
    {cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
  if (!response.ok) throw new Error('The current app version could not be checked.');
  return (await response.json()).build;
}

async function operatorBoundStorage() {
  const current = await operatorRead('meta','current');
  const previous = await operatorRead('meta','previous');
  const entries = await operatorTransaction(['entries'],'readonly',(tx,done) => {
    const request = tx.objectStore('entries').getAll();request.onsuccess = () => done(request.result);
  });
  const currentKeys = new Set(current ? [current.shellKey,...current.assets] : []);
  const previousKeys = new Set(previous ? [previous.shellKey,...previous.assets] : []);
  let count = entries.length, bytes = entries.reduce((sum,item) => sum + item.byteSize,0);
  const candidates = entries.filter(item => !currentKeys.has(item.key)).sort((a,b) =>
    Number(previousKeys.has(a.key))-Number(previousKeys.has(b.key)) || a.savedAt-b.savedAt);
  const remove = [];
  for (const item of candidates) {
    if (count <= OPERATOR_ASSET_COUNT + 2 && bytes <= OPERATOR_SHELL_LIMIT) break;
    remove.push(item.key);count--;bytes -= item.byteSize;
  }
  if (remove.length) await operatorTransaction(['entries'],'readwrite',tx => {
    for (const key of remove) tx.objectStore('entries').delete(key);
  });
}

async function operatorPrepare(build, suppliedAssets) {
  if (!/^[a-z0-9_.-]{1,180}$/i.test(build || '')) throw new Error('App version is unavailable.');
  const extra = [...new Set((Array.isArray(suppliedAssets)?suppliedAssets:[]).map(operatorAsset).filter(Boolean))];
  if (extra.length > OPERATOR_ASSET_COUNT) throw new Error('Too many app assets were requested.');
  const current = await operatorRead('meta','current');
  const ready = await operatorStatus(build);
  let shell, required;
  if (ready.ready) required = [...new Set([...current.assets,...extra])];
  else {
    if (await operatorVersion() !== build) throw new Error('A newer app version is ready. Reopen when your work is saved.');
    const response = await operatorFetch(new URL('/operator',self.location.origin).href,
      {cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',headers:{Accept:'text/html'}});
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('The app page could not be saved.');
    shell = await operatorEntry(response,'shell:'+build,2*1024*1024);
    required = [...new Set([...operatorHtmlAssets(await shell.body.text()),...extra])];
    if (!required.some(url => url.endsWith('.js'))) throw new Error('The app scripts could not be identified.');
  }
  if (required.length > OPERATOR_ASSET_COUNT) throw new Error('Too many app assets were requested.');
  let cursor = 0, total = shell?.byteSize || (await operatorRead('entries',current.shellKey))?.byteSize || 0;
  await Promise.all(Array.from({length:Math.min(3,required.length)},async() => {
    for (;;) {
      const url = required[cursor++];if (!url) return;
      let entry = await operatorRead('entries',url);
      if (!entry) {
        let response = await operatorFetch(url,{cache:'force-cache',credentials:'omit',redirect:'error'});
        // A browser can retain an explicitly cacheable 503 or HTML error under
        // an asset URL. One fresh read can recover it without poisoning the bundle.
        if (!operatorAssetResponse(url,response)) response = await operatorFetch(url,{cache:'reload',credentials:'omit',redirect:'error'});
        entry = await operatorSaveAsset(url,response);
      }
      total += entry.byteSize;
      if (total > OPERATOR_SHELL_LIMIT) throw new Error('The app exceeds available offline storage.');
    }
  }));
  if (shell && await operatorVersion() !== build) throw new Error('The app changed while preparing. Reopen when your work is saved.');
  const next = {key:'current',build,assets:required,shellKey:shell?.key || current.shellKey,preparedAt:Date.now()};
  await operatorTransaction(['entries','meta'],'readwrite',tx => {
    if (shell) tx.objectStore('entries').put(shell);
    if (current && current.build !== build) tx.objectStore('meta').put({...current,key:'previous'});
    tx.objectStore('meta').put(next);
  });
  await operatorBoundStorage();
  return operatorStatus(build);
}

function operatorWarm(build,assets) {
  // All tabs and builds share one writer. Each job reads the latest committed
  // required list; an older tab cannot replace a newer completed app bundle.
  const job = operatorPreparationQueue.then(() => operatorPrepare(build,assets));
  operatorPreparationQueue = job.catch(() => {});
  return job;
}

self.addEventListener('message',event => {
  const type = event.data?.type;
  if (!['RR_OPERATOR_OFFLINE_STATUS','RR_OPERATOR_PREPARE_OFFLINE'].includes(type) || !operatorPage(event.source?.url)) return;
  const reply = value => {try {event.ports?.[0]?.postMessage(value);}catch{}};
  event.waitUntil((async() => {
    try {
      const result = type === 'RR_OPERATOR_OFFLINE_STATUS' ? await operatorStatus(event.data.build) :
        await operatorWarm(event.data.build,event.data.assets);
      reply({...result,ok:true});
    } catch (error) {reply({ok:false,ready:false,error:error.message || 'Offline app preparation failed.'});}
  })());
});

async function operatorOfflinePage() {
  try {
    const current = await operatorRead('meta','current');
    const entry = current && (await operatorStatus(current.build)).ready && await operatorRead('entries',current.shellKey);
    if (entry) return operatorResponse(entry,true);
  } catch { /* A clear reconnect page also works when phone storage is unavailable. */ }
  return new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My Loads · Offline</title><style>body{margin:0;background:#0a0d14;color:#f7f8fa;font:18px system-ui;padding:32px}main{max-width:420px;margin:12vh auto}h1{font-size:28px}p{line-height:1.5;color:#c8d3df}button{font:inherit;background:#2459dc;color:white;border:0;border-radius:10px;padding:15px 28px}</style><main><h1>Connect once to open My Loads</h1><p>This phone has not finished saving the app for offline use. Connect to the internet, open your loads, then wait for Offline ready.</p><form action="/operator"><button>Try again</button></form></main></html>',
    {status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-MyLoad-Offline':'unprepared'}});
}

self.addEventListener('fetch',event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  if (request.mode === 'navigate' && operatorPage(request.url,true)) {
    event.respondWith((async() => {
      try {
        const response = await operatorFetch(request,{cache:'no-store'},2200);
        if (response.status < 500) return response;
      } catch { /* Previously prepared public shell survives no signal and slow failures. */ }
      return operatorOfflinePage();
    })());
    return;
  }
  const asset = operatorAsset(request.url);
  if (!asset) return;
  event.respondWith((async() => {
    try {const entry = await operatorRead('entries',asset);if (entry) return operatorResponse(entry);}catch{}
    try {
      const response = await fetch(request);
      if (response.ok) event.waitUntil(operatorSaveAsset(asset,response.clone()).then(operatorBoundStorage).catch(()=>{}));
      return response;
    } catch {return Response.error();}
  })());
});
