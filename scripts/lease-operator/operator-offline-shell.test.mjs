import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {operatorShellAssets} from '../../app/operator/operatorOfflineShell.js';
const source = await readFile(new URL('../../public/operator-offline-sw.js',import.meta.url),'utf8');

function worker() {
  const handlers = new Map(), requests = [], storage = [];
  const context = vm.createContext({URL,Headers,Response,Blob,AbortController,Map,Set,setTimeout,clearTimeout,
    self:{location:new URL('https://myload.example/operator-load-alerts-sw.js'),addEventListener:(name,handler)=>handlers.set(name,handler)},
    indexedDB:{open(){storage.push('open');throw Error('No saved fixture shell');}},
    fetch:async(url,options)=>{requests.push({url,options});throw Error('Fixture has no network');},
  });
  vm.runInContext(source,context);
  return {context,handlers,requests,storage};
}

test('worker never intercepts auth links, private APIs, mutations, RSC requests or scanner models',async()=>{
  const {handlers,requests,storage} = worker();
  const urls = ['/operator?code=private','/operator?access_token=private','/operator?notice=fixture',
    '/operator/confirm?token_hash=private','/operator/carrier','/api/operator/private',
    '/operator/doc-aligner/ort-1.21.0/ort.wasm','/scanner-models/document.onnx',
    '/_next/static/chunks/fixture-secret.js?token_hash=private','https://another.example/_next/static/chunks/fixture.js'];
  const send = (url,other={}) => handlers.get('fetch')({request:{url:new URL(url,'https://myload.example').href,
    method:'GET',mode:'navigate',headers:new Headers(),...other},respondWith(){assert.fail('This request must stay network-authoritative.');},waitUntil(){assert.fail('No cache write expected.');}});
  for(const url of urls)send(url);
  for(const method of ['POST','PUT','DELETE','HEAD'])send('/_next/static/chunks/fixture.js',{method});
  send('/operator',{mode:'cors'});
  send('/operator',{headers:new Headers({authorization:'Bearer private'})});
  assert.deepEqual(requests,[]);assert.deepEqual(storage,[]);
});

test('messages from another page or origin cannot warm the operator shell',()=>{
  const {handlers,requests,storage}=worker();
  for(const url of ['https://another.example/operator','https://myload.example/','https://myload.example/operator/carrier']){
    handlers.get('message')({source:{url},data:{type:'RR_OPERATOR_PREPARE_OFFLINE',build:'fixture-build'},
      waitUntil(){assert.fail('Unrelated page cannot start shell preparation.');}});
  }
  assert.deepEqual(requests,[]);assert.deepEqual(storage,[]);
});

test('navigation failure gives a clear reconnect page when phone storage is missing',async()=>{
  const {handlers}=worker();let response;
  handlers.get('fetch')({request:{url:'https://myload.example/operator',method:'GET',mode:'navigate',headers:new Headers()},
    respondWith(value){response=value;}});
  const page=await response;assert.equal(page.status,503);assert.equal(page.headers.get('x-myload-offline'),'unprepared');
  assert.match(await page.text(),/Connect once to open My Loads/);
});

test('corrupt or redirected asset responses cannot become a ready offline bundle',async()=>{
  const {context,storage}=worker();
  await assert.rejects(()=>context.operatorSaveAsset('https://myload.example/_next/static/chunks/fixture.js',
    new Response('<html>Temporary sign-in page</html>',{headers:{'Content-Type':'text/html'}})),/wrong file type/);
  await assert.rejects(()=>context.operatorEntry(new Response('partial',{status:206}), 'fixture'),/unavailable/);
  await assert.rejects(()=>context.operatorEntry(new Response('too big',{headers:{'Content-Length':'999999999'}}),'fixture'),/limit/);
  assert.deepEqual(storage,[]);
  const entry=await context.operatorEntry(new Response('public code',{headers:{'Content-Type':'application/javascript','Set-Cookie':'private=token','Authorization':'Bearer private'}}),'fixture');
  const names=Array.from(entry.headers,pair=>pair[0]);assert.deepEqual(names,['content-type']);
});

test('warming uses only loaded same-origin static assets and excludes models and account URLs',()=>{
  const origin='https://myload.example';
  const win={location:{origin},performance:{getEntriesByType:()=>[
    {name:origin+'/_next/static/chunks/abc-123.js'},
    {name:origin+'/_next/static/chunks/abc-123.js'},
    {name:origin+'/_next/static/media/font-123.woff2'},
    {name:origin+'/_next/static/chunks/def-456.css?dpl=dpl_fixture'},
    {name:origin+'/api/operator/private'},
    {name:origin+'/operator/doc-aligner/ort-1.21.0/ort.wasm'},
    {name:origin+'/scanner-models/document.onnx'},
    {name:'https://another.example/_next/static/chunks/other.js'},
    {name:origin+'/_next/static/chunks/no.js?access_token=secret'},
  ]},document:{querySelectorAll:()=>[{src:origin+'/_next/static/chunks/startup-123.js'}]}};
  assert.deepEqual(operatorShellAssets(win),[
    origin+'/_next/static/chunks/abc-123.js',origin+'/_next/static/media/font-123.woff2',
    origin+'/_next/static/chunks/def-456.css?dpl=dpl_fixture',origin+'/_next/static/chunks/startup-123.js',
  ]);
});

test('an offline launch with the old push worker upgrades once when signal returns',async()=>{
  const {registerOperatorWorker}=await import('../../app/operator/loadAlerts.js');
  const saved=['navigator','location'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  const active={state:'activated',scriptURL:'https://myload.example/operator-load-alerts-sw.js?v=offline1',addEventListener(){},removeEventListener(){}};
  const current={scope:'https://myload.example/operator',active},legacy={scope:current.scope,active:{...active,scriptURL:'https://myload.example/operator-load-alerts-sw.js?v=detention1'}};
  let calls=0;
  const navigator={onLine:false,serviceWorker:{getRegistration:async()=>legacy,register:async()=>{calls++;return current;}}};
  Object.defineProperty(globalThis,'navigator',{value:navigator,configurable:true});
  Object.defineProperty(globalThis,'location',{value:new URL('https://myload.example/operator'),configurable:true});
  try {
    assert.equal(await registerOperatorWorker(),legacy);assert.equal(calls,0);
    navigator.onLine=true;assert.equal(await registerOperatorWorker(),current);assert.equal(calls,1);
    assert.equal(await registerOperatorWorker(),current);assert.equal(calls,1,'Repeated readiness reads share registration.');
  } finally {for(const [key,descriptor] of saved){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
});
