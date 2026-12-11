// Real IndexedDB on an isolated local origin, using synthetic records only.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const moduleFile=new URL('../../app/operator/operatorOfflineData.js',import.meta.url);
const server=createServer(async(req,res)=>{
  if(req.url==='/operatorOfflineData.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(moduleFile));return;}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Offline data test</title>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try {
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  const results=await page.evaluate(async()=>{
    const {createOperatorOfflineStore}=await import('/operatorOfflineData.js');
    let now=Date.now();
    const store=createOperatorOfflineStore({now:()=>now});
    const a={userId:'driver-a',operatorId:'operator-a'},b={userId:'driver-b',operatorId:'operator-b'};
    const member=scope=>({id:scope.operatorId,workspace_kind:'leased',driver_user_id:scope.userId,driver_name:'Synthetic driver'});
    const check=(value,message)=>{if(!value)throw Error(message);};
    const results=[];
    const owned={id:'operator-owned',workspace_kind:'leased',driver_user_id:'owned-driver',carrier_user_id:a.userId};
    await store.saveMembership(a.userId,[member(a),member(b),owned],{email:'driver-a@example.test'});
    await store.saveMembership(b.userId,[member(b)],{email:'driver-b@example.test'});
    check((await store.readMembership(a.userId)).operators.length===2,'Verified carrier-owned driver stays available; foreign workspace is excluded');
    check(await store.saveSnapshot({...a,operatorId:owned.id},'loads',{loads:[],pods:[]}), 'Carrier can save a verified driver preview');
    await store.saveSnapshot(a,'loads',{loads:[{id:'load-a',operator_id:a.operatorId,pickup_address:'Synthetic pickup'}],pods:[]});
    await store.saveSnapshot(b,'loads',{loads:[{id:'load-b',operator_id:b.operatorId}],pods:[]});
    check((await store.readSnapshot(a,'loads')).value.loads[0].id==='load-a','Own snapshot restored');
    check(await store.readSnapshot({...a,operatorId:b.operatorId},'loads')===null,'Operator boundary enforced');
    check(await store.saveSnapshot({...a,operatorId:b.operatorId},'loads',[])===false,'Foreign writes rejected');
    await store.saveSnapshot(a,'route:load-a',[]);
    check(Array.isArray((await store.readSnapshot(a,'route:load-a')).value),'Confirmed empty lists remain a saved result');
    check((await store.readSnapshots(a)).some(row=>row.kind==='loads'&&row.savedAt===now),'Typed snapshot manifest includes freshness');
    let secretBlocked=false;
    try {await store.saveSnapshot(a,'pay',{access_token:'never-save'});} catch {secretBlocked=true;}
    check(secretBlocked,'Session credentials cannot enter snapshot records');
    results.push('account/operator boundaries, own membership filtering, empty snapshots and credential exclusion');

    const blob=new Blob(['synthetic verified original'],{type:'application/pdf'});
    const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await bytes.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');
    const doc={id:'document-a',operator_id:a.operatorId,load_id:'load-a',file_name:'synthetic.pdf',mime_type:'application/pdf',is_ready:true,byte_size:blob.size,sha256:await digest(blob)};
    await store.saveOriginal(a,doc,blob);
    await store.saveOriginal(a,doc,blob,{namespace:'wallet'});
    check((await store.readOriginal(a,doc.id)).blob.size===blob.size,'Verified original restored');
    check((await store.listOriginals(a)).length===2,'Load and wallet IDs cannot collide');
    check(await store.readOriginal(b,doc.id)===null,'Another account cannot read the original');
    let badHash=false;
    try {await store.saveOriginal(a,{...doc,id:'bad-hash',sha256:'0'.repeat(64)},blob);} catch {badHash=true;}
    check(badHash,'Unverified bytes rejected');
    let wrongWorkspace=false;
    try {await store.saveOriginal(a,{...doc,operator_id:b.operatorId},blob);} catch {wrongWorkspace=true;}
    check(wrongWorkspace,'Wrong workspace original rejected');
    results.push('exact original bytes, namespace isolation and independent SHA-256 confirmation');

    const open=()=>new Promise((resolve,reject)=>{const request=indexedDB.open('road-ready-operator-offline-v1',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    const db=await open();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('files','readwrite');
      tx.objectStore('files').put({key:JSON.stringify(['original',a.userId,a.operatorId,'load',doc.id]),blob:new Blob(['x'.repeat(blob.size)])});
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });
    db.close();
    check(await store.readOriginal(a,doc.id)===null,'Same-size damaged local bytes must not open');
    results.push('damaged local file cannot masquerade as the original');

    const failedPurge=createOperatorOfflineStore({indexedDB:()=>null,now:()=>now});
    try {await failedPurge.forgetUser(a.userId);} catch {}
    check(await store.readMembership(a.userId)===null,'Revocation blocks an already open store');
    const reopened=createOperatorOfflineStore({now:()=>now});
    check((await reopened.readSnapshots(a)).length===0,'Revocation survives reopening even if purge failed');
    await reopened.saveMembership(a.userId,[member(a)],{email:'driver-a@example.test'});
    check(await reopened.readSnapshot(a,'loads')===null,'New login cannot revive the old epoch after failed purge');
    check((await reopened.listOriginals(a)).length===0,'New login cannot revive old files after failed purge');
    check((await store.readSnapshot(b,'loads')).value.loads[0].id==='load-b','Revoking one account leaves another account intact');
    results.push('durable revocation and failed-purge isolation across reopen and verified relogin');

    const fullStorage={getItem:key=>localStorage.getItem(key),removeItem:key=>localStorage.removeItem(key),setItem(){throw Error('Quota exceeded');}};
    const quotaStore=createOperatorOfflineStore({storage:fullStorage,now:()=>now});
    try {quotaStore.revokeUser(b.userId);} catch {}
    check(localStorage.getItem('rr:operator-offline:account:'+b.userId)===null,'Failed tombstone removes the older persistent grant');
    const quotaReopen=createOperatorOfflineStore({now:()=>now});
    check(await quotaReopen.readMembership(b.userId)===null,'Missing marker after quota failure blocks saved reads');
    await quotaReopen.saveMembership(b.userId,[member(b)],{email:'driver-b@example.test'});
    check(await quotaReopen.readSnapshot(b,'loads')===null,'New verified login after quota failure cannot revive the old epoch');
    results.push('quota-failed revocation stays blocked across restart and subsequent verified login');

    for(let i=0;i<84;i++) {now++;await reopened.saveSnapshot(a,'route:load-'+i,[{key:'pickup-'+i}]);}
    check((await reopened.readSnapshots(a)).length===80,'Snapshot count remains bounded');
    check(await reopened.readSnapshot(a,'route:load-0')===null,'Oldest snapshot evicted');
    check((await reopened.readSnapshot(a,'route:load-83')).value[0].key==='pickup-83','Newest snapshot retained');
    for(let i=0;i<66;i++) {now++;await reopened.saveOriginal(a,{...doc,id:'document-'+i},blob);}
    check((await reopened.listOriginals(a)).length===64,'File count remains bounded');
    check(await reopened.readOriginal(a,'document-0')===null,'Oldest file evicted');
    check((await reopened.readOriginal(a,'document-65')).blob.size===blob.size,'Newest file retained');
    results.push('bounded information and file retention preserves newest useful records');

    now+=31*24*60*60*1000;
    check(await reopened.readMembership(a.userId)===null,'Expired last-verification cannot grant a saved workspace');
    await reopened.saveMembership(a.userId,[member(a)],{email:'driver-a@example.test'});
    check((await reopened.readSnapshots(a)).length===0,'Refreshing membership does not make expired data current');
    check((await reopened.listOriginals(a)).length===0,'Expired files remain unavailable');
    await reopened.saveSnapshot(a,'loads',{loads:[],pods:[]});
    check((await reopened.readSnapshot(a,'loads')).value.loads.length===0,'New verified records work after refresh');
    await reopened.saveMembership(a.userId,[]);
    check(await reopened.readMembership(a.userId)===null,'Empty authoritative membership revokes saved access');
    results.push('freshness expiry and explicit empty-access revocation');
    return results;
  });
  assert.equal(results.length,7);
  for(const result of results)console.log('PASS — '+result);
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
