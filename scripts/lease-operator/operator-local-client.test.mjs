import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperatorLocalClient,operatorReadSignature} from '../../app/operator/operatorLocalClient.js';
import {warmOperatorReads} from '../../app/operator/operatorWarmReads.js';
import {documentQueueScope,verifyDocumentQueueScope} from '../../app/operator/pendingStopDocuments.js';

const copy=value=>value==null?value:structuredClone(value);
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
async function until(check){for(let i=0;i<100;i++){if(await check())return;await delay(5);}assert.fail('Expected asynchronous adapter event');}

function fixture(t,{online=true,response,sessionResponse}={}){
  const scope={userId:'driver-a',operatorId:'operator-a'};
  const state={online,allowed:true,epoch:'grant-a',now:Date.parse('2026-12-11T18:00:00Z'),calls:[],authCalls:0,
    writes:[],revoked:[],denials:[],records:new Map(),remembered:{user:{id:scope.userId,email:'a@example.test'},access_token:'fixture-token'}};
  const matching=input=>input?.userId===scope.userId&&input?.operatorId===scope.operatorId;
  const store={
    async readWorkflowGrant(input){return state.allowed&&matching(input)?{...scope,epoch:state.epoch}:null;},
    async validateWorkflowGrant(input,epoch){return state.allowed&&matching(input)&&epoch===state.epoch;},
    async readSnapshot(input,kind){const row=state.records.get(kind);return state.allowed&&matching(input)&&row?.epoch===state.epoch?copy(row):null;},
    async readSnapshots(input){return state.allowed&&matching(input)?[...state.records].filter(([,row])=>row.epoch===state.epoch).map(([kind,row])=>({kind,...copy(row)})):[];},
    async saveSnapshot(input,kind,value,options={}){
      if(state.beforeSave)await state.beforeSave(options);
      if(!state.allowed||!matching(input)||options.epoch!==state.epoch)return false;
      const row={value:copy(value),epoch:options.epoch,savedAt:state.now};state.records.set(kind,row);state.writes.push({kind,...row});return true;
    },
    revokeUser(userId){state.allowed=false;state.revoked.push(userId);state.epoch='revoked-'+state.revoked.length;if(state.revokeThrows)throw Error('Storage full');},
  };
  const networkBuilder=(type,name,args={},calls=[])=>new Proxy({}, {get(_target,method){
    if(method==='then')return (resolve,reject)=>Promise.resolve().then(()=>{
      const request={type,name,args:copy(args),calls};state.calls.push(request);
      return state.response?state.response(request):{data:[{id:'load-a',operator_id:scope.operatorId,status:'assigned'}],error:null,status:200};
    }).then(resolve,reject);
    return (...values)=>networkBuilder(type,name,args,[...calls,[method,values]]);
  }});
  state.response=response;
  const network={from:name=>networkBuilder('from',name),rpc:(name,args)=>networkBuilder('rpc',name,args),
    auth:{async getSession(){state.authCalls++;return state.sessionResponse?state.sessionResponse():{data:{session:copy(state.remembered)},error:null};}},
    unchangedMethod(){return this===network;},
  };
  state.sessionResponse=sessionResponse;
  function make(){return createOperatorLocalClient({client:network,scope,session:()=>state.remembered,store,
    online:()=>state.online,now:()=>state.now,onDenied:error=>state.denials.push(error)});}
  const adapter=make();
  t.after(()=>adapter.operatorLocalFirst.stop());
  const seed=(kind,value)=>state.records.set(kind,{value:copy(value),savedAt:state.now,epoch:state.epoch});
  const loads=(c=adapter)=>c.from('rr_lease_loads').select('id,operator_id,status').eq('operator_id',scope.operatorId);
  return {adapter,make,network,state,store,scope,seed,loads};
}

test('read signatures keep account/filter/projection identity and ignore transient AbortSignals',()=>{
  const base=[['select',['id,status']],['eq',['operator_id','operator-a']]];
  const a=operatorReadSignature('rpc','route',{b:2,a:1},base);
  assert.equal(a,operatorReadSignature('rpc','route',{a:1,b:2},[...base,['abortSignal',[new AbortController().signal]]]));
  assert.notEqual(a,operatorReadSignature('rpc','route',{a:1,b:2},[['select',['*']],base[1]]));
  assert.notEqual(a,operatorReadSignature('rpc','route',{a:1,b:2},[base[0],['eq',['operator_id','operator-b']]]));
});

test('normal chainable queries cache exact responses and protect cached values from UI mutation',async t=>{
  const f=fixture(t);
  const query=f.loads().order('status',{ascending:false}).range(0,9);
  const [first,second]=await Promise.all([query,query]);
  assert.equal(f.state.calls.length,1,'awaiting one query twice does not execute it twice');
  assert.equal(first.data[0].id,'load-a');assert.deepEqual(second,first);
  assert.deepEqual(f.state.calls[0].calls.map(([method])=>method),['select','eq','order','range']);
  assert.equal(f.state.writes.length,1);assert.equal(f.state.writes[0].epoch,'grant-a');
  first.data[0].status='modified by UI';f.state.online=false;
  const offline=await f.loads().order('status',{ascending:false}).range(0,9);
  assert.equal(offline.data[0].status,'assigned');assert.equal(f.state.calls.length,1);
  assert.equal(f.adapter.networkClient,f.network);assert.equal(f.adapter.unchangedMethod(),true);
});

test('cold offline normal loads use the verified coarse snapshot with sort before pagination',async t=>{
  const f=fixture(t,{online:false});
  f.seed('loads',{loads:[
    {id:'first',operator_id:f.scope.operatorId,status:'assigned',pickup_at:'2026-12-09'},
    {id:'third',operator_id:f.scope.operatorId,status:'picked_up',pickup_at:'2026-12-11'},
    {id:'second',operator_id:f.scope.operatorId,status:'assigned',pickup_at:'2026-12-10'},
    {id:'hidden',operator_id:'operator-other',status:'assigned',pickup_at:'2026-12-12'},
    {id:'cancelled',operator_id:f.scope.operatorId,status:'cancelled',pickup_at:'2026-12-13'},
  ],pods:[{id:'pod-a'}],openTerminalIds:['first']});
  const result=await f.adapter.from('rr_lease_loads').select('*').eq('operator_id',f.scope.operatorId)
    .not('status','in','(staging,cancelled)').order('pickup_at',{ascending:false}).range(0,0);
  assert.deepEqual(result.data.map(row=>row.id),['third']);
  const single=await f.loads().eq('id','second').maybeSingle();assert.equal(single.data.id,'second');
  const pods=await f.adapter.rpc('rr_lease_step3_pod_status',{p_operator_id:f.scope.operatorId});
  assert.deepEqual(pods.data,[{id:'pod-a'}]);
  const open=await f.adapter.rpc('rr_driver_open_terminal_loads',{p_operator_id:f.scope.operatorId});
  assert.deepEqual(open.data,['first']);assert.equal(f.state.calls.length,0);
});

test('offline route uses the same scoped read plus local projection without changing server evidence',async t=>{
  const f=fixture(t,{online:false});
  f.seed('loads',{loads:[{id:'load-a',operator_id:f.scope.operatorId}]});
  f.seed('route:load-a',[{key:'pickup',arrivedAt:null,terminalProgress:null,workflowRouteVersion:'route-1'}]);
  f.seed('route:foreign',[{key:'other',arrivedAt:'private'}]);
  f.adapter.operatorLocalFirst.setRouteProjector((id,rows)=>rows.map(row=>({...row,arrivedAt:'2026-12-11T18:00:00Z',localOnly:true})));
  const result=await f.adapter.rpc('rr_lease_driver_route',{p_load_id:'load-a'});
  assert.equal(result.data[0].localOnly,true);assert.equal(result.data[0].workflowRouteVersion,'route-1');
  assert.equal(f.state.records.get('route:load-a').value[0].arrivedAt,null);
  const foreign=await f.adapter.rpc('rr_lease_driver_route',{p_load_id:'foreign'});
  assert.equal(foreign.data,null);assert.ok(foreign.error);assert.equal(f.state.calls.length,0);
});

test('an exact warmed query reopens offline, while uncached and other-workspace queries fail closed',async t=>{
  const f=fixture(t);await f.loads();f.state.online=false;
  const reopened=f.make();t.after(()=>reopened.operatorLocalFirst.stop());
  assert.equal((await f.loads(reopened)).data[0].id,'load-a');
  const other=await reopened.from('rr_lease_loads').select('*').eq('operator_id','operator-b');
  assert.equal(other.data,null);assert.ok(other.error);
  const different=await reopened.from('rr_lease_settlements').select('*').eq('operator_id',f.scope.operatorId);
  assert.equal(different.error.code,'OPERATOR_NOT_SAVED');assert.equal(f.state.calls.length,1);
});

test('offline writes and unallowlisted RPCs never reach the network or read cache',async t=>{
  const f=fixture(t,{online:false});
  for(const run of [
    ()=>f.loads().update({status:'delivered'}),
    ()=>f.adapter.from('rr_lease_loads').insert({id:'unsafe'}).select('*'),
    ()=>f.adapter.from('rr_lease_loads').delete().eq('operator_id',f.scope.operatorId),
    ()=>f.adapter.rpc('rr_driver_terminal_step',{p_load_id:'load-a',p_stop_key:'pickup',p_action:'complete'}),
  ]){const result=await run();assert.equal(result.error.code,'OPERATOR_OFFLINE');assert.equal(result.data,null);}
  assert.equal(f.state.calls.length,0);assert.equal(f.state.writes.length,0);
  f.state.online=true;await f.adapter.from('rr_lease_loads').update({status:'picked_up'}).eq('operator_id',f.scope.operatorId);
  assert.equal(f.state.calls.length,1);assert.equal(f.state.writes.length,0);
});

test('cache refresh emits changes once and identical re-reads cannot start a refresh loop',async t=>{
  const f=fixture(t);let notifications=0;
  const pending=[];
  f.adapter.operatorLocalFirst.subscribe(()=>{notifications++;pending.push(Promise.resolve(f.loads()));});
  await f.loads();await until(()=>notifications===1);await Promise.all(pending);await delay(60);
  assert.equal(f.state.calls.length,1);assert.equal(notifications,1);
  f.adapter.operatorLocalFirst.invalidate();await until(()=>f.state.calls.length===2);await delay(80);
  assert.equal(notifications,2,'the explicit invalidation emits once; identical network data adds no event');
  assert.equal(f.state.calls.length,2);
  f.state.response=()=>({data:[{id:'load-a',operator_id:f.scope.operatorId,status:'picked_up'}],error:null,status:200});
  f.state.now+=16000;await f.loads();await until(()=>notifications===3);await delay(60);
  assert.equal(f.state.calls.length,3);assert.equal((await f.loads()).data[0].status,'picked_up');
});

test('an observed 401 revokes warm cache and never falls back after network loss',async t=>{
  const f=fixture(t);await f.loads();f.state.now+=16000;
  f.state.response=()=>({data:null,error:{message:'Invalid token',code:'PGRST301'},status:401});
  await f.loads();await until(()=>f.state.denials.length===1);
  assert.deepEqual(f.state.revoked,[f.scope.userId]);f.state.online=false;
  const offline=await f.loads();assert.equal(offline.error.code,'42501');assert.equal(offline.data,null);
  const auth=await f.adapter.auth.getSession();assert.equal(auth.data.session,null);assert.ok(auth.error);
});

test('storage failure during a denial still clears cache and notifies the workspace',async t=>{
  const f=fixture(t);await f.loads();f.state.revokeThrows=true;f.state.now+=16000;
  f.state.response=()=>({data:null,error:{message:'Permission denied',code:'42501'},status:403});
  await f.loads();await until(()=>f.state.denials.length===1);f.state.online=false;
  assert.equal((await f.loads()).error.code,'42501');assert.equal(f.state.denials[0].status,403);
});

test('offline auth uses only the verified current account and never combines identities',async t=>{
  const f=fixture(t,{online:false});
  const first=await f.adapter.auth.getSession();assert.equal(first.data.session.user.id,f.scope.userId);
  assert.equal(first.data.session.offlineOnly,true);assert.equal(f.state.authCalls,0);
  f.state.remembered={user:{id:'driver-b',email:'b@example.test'},access_token:'other-token'};
  const other=await f.adapter.auth.getSession();assert.equal(other.data.session,null);assert.equal(other.error.code,'42501');
  f.state.remembered={user:{id:f.scope.userId}};f.adapter.operatorLocalFirst.stop();
  assert.equal((await f.adapter.auth.getSession()).data.session,null);
});

test('local document identity is immediate phone authority without SDK authentication or network reads',async t=>{
  const f=fixture(t),load={id:'load-a',operator_id:f.scope.operatorId},stop={key:'pickup'};
  f.state.sessionResponse=()=>{assert.fail('Saving a phone document must not wait for SDK authentication');};
  for(const online of [true,false]){
    f.state.online=online;
    const identity=await f.adapter.operatorLocalFirst.identity();
    assert.deepEqual(identity,f.scope);
    identity.userId='mutated-copy';
    assert.deepEqual(await f.adapter.operatorLocalFirst.identity(),f.scope);
    const scope=await documentQueueScope(f.adapter,load,stop,'pickup');
    assert.deepEqual(scope,{...f.scope,loadId:load.id,stopKey:stop.key,purpose:'pickup'});
    await verifyDocumentQueueScope(f.adapter,scope);
  }
  assert.equal(f.state.authCalls,0);assert.equal(f.state.calls.length,0);
});

test('local documents reject revoked authority, changed accounts and another operator',async t=>{
  const f=fixture(t,{online:false}),load={id:'load-a',operator_id:f.scope.operatorId},stop={key:'pickup'};
  const scope=await documentQueueScope(f.adapter,load,stop,'pickup');
  await assert.rejects(documentQueueScope(f.adapter,{...load,operator_id:'operator-b'},stop,'pickup'),/assigned stop/);
  await assert.rejects(verifyDocumentQueueScope(f.adapter,{...scope,operatorId:'operator-b'}),/same workspace/);
  f.state.allowed=false;
  assert.equal(await f.adapter.operatorLocalFirst.identity(),null);
  await assert.rejects(documentQueueScope(f.adapter,load,stop,'pickup'),/assigned stop/);
  await assert.rejects(verifyDocumentQueueScope(f.adapter,scope),/same workspace/);
  f.state.allowed=true;f.state.remembered={user:{id:'driver-b'}};
  assert.equal(await f.adapter.operatorLocalFirst.identity(),null);
  await assert.rejects(verifyDocumentQueueScope(f.adapter,scope),/same workspace/);
  f.state.remembered=null;
  assert.equal(await f.adapter.operatorLocalFirst.identity(),null);
  assert.equal(f.state.authCalls,0);assert.equal(f.state.calls.length,0);
});

test('a local identity cannot escape after account change or stop during grant validation',async t=>{
  for(const action of ['switch','stop']){
    const f=fixture(t),pending=deferred();let validating=false;
    f.store.validateWorkflowGrant=()=>{validating=true;return pending.promise;};
    const identity=f.adapter.operatorLocalFirst.identity();
    await until(()=>validating);
    if(action==='switch')f.state.remembered={user:{id:'driver-b'}};
    else f.adapter.operatorLocalFirst.stop();
    pending.resolve(true);
    assert.equal(await identity,null,action);
    assert.equal(f.state.authCalls,0);assert.equal(f.state.calls.length,0);
  }
});

test('a grant invalidated while local identity is being read cannot authorize document persistence',async t=>{
  const f=fixture(t),pending=deferred();let reading=false;
  f.store.readWorkflowGrant=()=>{reading=true;return pending.promise;};
  const scope=documentQueueScope(f.adapter,{id:'load-a',operator_id:f.scope.operatorId},{key:'pickup'},'pickup');
  await until(()=>reading);f.state.epoch='grant-b';
  pending.resolve({...f.scope,epoch:'grant-a'});
  await assert.rejects(scope,/assigned stop/);
  assert.equal(f.state.authCalls,0);assert.equal(f.state.calls.length,0);
});

test('resolved and thrown auth connection failures use saved identity, while denial and logout revoke it',async t=>{
  const f=fixture(t);
  f.state.sessionResponse=async()=>{throw Object.assign(Error('Failed to fetch'),{status:0});};
  assert.equal((await f.adapter.auth.getSession()).data.session.offlineOnly,true);
  f.state.sessionResponse=async()=>({data:{session:null},error:{message:'Failed to fetch',status:0}});
  assert.equal((await f.adapter.auth.getSession()).data.session.offlineOnly,true);
  f.state.sessionResponse=async()=>({data:{session:null},error:{message:'Unauthorized',status:401}});
  assert.equal((await f.adapter.auth.getSession()).data.session,null);assert.equal(f.state.revoked.length,1);
  f.state.online=false;assert.equal((await f.adapter.auth.getSession()).data.session,null);
  f.state.allowed=true;f.state.epoch='grant-b';f.state.online=true;
  f.state.sessionResponse=async()=>({data:{session:null},error:null});
  const logout=await f.adapter.auth.getSession();assert.equal(logout.data.session,null);assert.equal(logout.error.code,'42501');
  assert.equal(f.state.revoked.length,2);
});

test('a session response cannot escape after account switch or workspace stop',async t=>{
  const f=fixture(t),request=deferred();
  f.state.sessionResponse=()=>request.promise;
  const pending=f.adapter.auth.getSession();await until(()=>f.state.authCalls===1);
  const old=copy(f.state.remembered);f.state.remembered={user:{id:'driver-b'},access_token:'other'};
  request.resolve({data:{session:old},error:null});
  const result=await pending;assert.equal(result.data.session,null);assert.equal(result.error.code,'42501');
  f.state.remembered=old;f.state.allowed=true;f.state.epoch='grant-b';const next=deferred();f.state.sessionResponse=()=>next.promise;
  const stopped=f.adapter.auth.getSession();await until(()=>f.state.authCalls===2);f.adapter.operatorLocalFirst.stop();
  next.resolve({data:{session:old},error:null});
  assert.equal((await stopped).data.session,null);
});

test('an old response cannot be stamped into a new login epoch during persistence',async t=>{
  const f=fixture(t);let captured;
  f.state.beforeSave=options=>{captured=options.epoch;f.state.epoch='grant-b';};
  const result=await f.loads();assert.equal(captured,'grant-a');
  assert.equal(result.error.code,'42501');assert.equal(result.data,null);assert.equal(f.state.writes.length,0);
  f.state.online=false;f.state.beforeSave=null;
  assert.equal((await f.loads()).error.code,'OPERATOR_NOT_SAVED');
});

test('stopping a workspace discards in-flight reads before persisting or notifying',async t=>{
  const pending=deferred(),f=fixture(t,{response:()=>pending.promise});let notifications=0;
  f.adapter.operatorLocalFirst.subscribe(()=>notifications++);
  const read=Promise.resolve(f.loads());await until(()=>f.state.calls.length===1);f.adapter.operatorLocalFirst.stop();
  pending.resolve({data:[{id:'load-a',operator_id:f.scope.operatorId,status:'assigned'}],error:null,status:200});
  const result=await read;assert.equal(result.error.code,'42501');assert.equal(f.state.writes.length,0);
  await delay(40);assert.equal(notifications,0);
});

test('cached reads reject a changed account before and during local grant validation',async t=>{
  const f=fixture(t);await f.loads();f.state.online=false;
  const original=copy(f.state.remembered);
  f.state.remembered={user:{id:'driver-b'}};
  const changed=await f.loads();assert.equal(changed.data,null);assert.equal(changed.error.code,'42501');
  assert.equal(f.state.calls.length,1);
  f.state.remembered=original;
  const pending=deferred();let validating=false;
  f.store.validateWorkflowGrant=()=>{validating=true;return pending.promise;};
  const reading=Promise.resolve(f.loads());await until(()=>validating);
  f.state.remembered={user:{id:'driver-b'}};pending.resolve(true);
  const during=await reading;assert.equal(during.data,null);assert.equal(during.error.code,'42501');
  assert.equal(f.state.calls.length,1);assert.equal(f.state.writes.length,1);
});

test('an in-flight read cannot save or display the old account after switching accounts',async t=>{
  const pending=deferred(),f=fixture(t,{response:()=>pending.promise});let notifications=0;
  f.adapter.operatorLocalFirst.subscribe(()=>notifications++);
  const reading=Promise.resolve(f.loads());await until(()=>f.state.calls.length===1);
  f.state.remembered={user:{id:'driver-b'}};
  pending.resolve({data:[{id:'load-a',operator_id:f.scope.operatorId,status:'assigned'}],error:null,status:200});
  const result=await reading;assert.equal(result.data,null);assert.equal(result.error.code,'42501');
  assert.equal(f.state.writes.length,0);await delay(40);assert.equal(notifications,0);
});

test('normal-tab background warming is scoped, read-only and bounded even with cached refreshes',async t=>{
  let active=0,maximum=0;
  const f=fixture(t,{response:async request=>{
    active++;maximum=Math.max(maximum,active);await delay(3);active--;
    if(request.name==='rr_lease_driver_route')return {data:[{key:'pickup',kind:'pickup'},{key:'drop',kind:'delivery'}],error:null};
    if(request.name==='rr_pickup_mail_status')return {data:{status:'unavailable',reason:'Confirm loading first.',
      recipient:'broker@example.test',cc:'a@example.test',loadNumber:'TEST',awaitBrokerOk:true},error:null};
    if(request.name==='rr_lease_settlement_totals')return {data:[{settlement_id:'statement-a',operator_id:f.scope.operatorId}],error:null};
    if(request.name==='rr_driver_notices')return {data:{items:[],total:0},error:null};
    return {data:[],error:null,status:200};
  }});
  const operator={id:f.scope.operatorId,workspace_kind:'leased',driver_user_id:f.scope.userId,carrier_user_id:'owner'};
  const loads=[{id:'load-a',operator_id:operator.id,load_type:'FREIGHT',status:'assigned'},
    {id:'foreign',operator_id:'other',load_type:'FREIGHT',status:'assigned'},
    {id:'staging',operator_id:operator.id,load_type:'FREIGHT',status:'staging'}];
  f.seed('loads',{loads});
  const first=await warmOperatorReads(f.adapter,operator,loads).done;
  assert.equal(first.failed,0);assert.ok(first.completed>=18);assert.equal(first.originals,0);
  assert.ok(maximum<=2,`maximum actual network requests ${maximum}`);
  assert.ok(!f.state.calls.some(request=>['foreign','staging'].includes(request.args?.p_load_id)));
  assert.ok(f.state.calls.every(request=>!request.calls.some(([method])=>['insert','upsert','update','delete'].includes(method))));
  assert.ok(f.state.calls.every(request=>request.type!=='rpc'||!/(apply|send|claim|complete|arrive)/.test(request.name)));
  assert.ok(f.state.calls.some(request=>request.name==='rr_lease_wallet_requirements'&&request.calls.some(([method,args])=>method==='range'&&args[0]===0&&args[1]===199)));
  assert.ok(f.state.calls.some(request=>request.name==='rr_lease_cost_reviews'));
  const before=f.state.calls.length;f.state.now+=16000;maximum=0;
  await warmOperatorReads(f.adapter,operator,loads).done;
  assert.ok(f.state.calls.length>before,'stale cached reads are refreshed');
  assert.ok(maximum<=2,`maximum refresh network requests ${maximum}`);
  f.state.online=false;
  const pickup=await f.adapter.rpc('rr_pickup_mail_status',{p_load_id:'load-a',p_stop_key:'pickup'});
  assert.equal(pickup.data.cc,'a@example.test');assert.equal(pickup.data.status,'unavailable');
  const cost=await f.adapter.from('rr_lease_cost_reviews').select('kind,outcome').eq('settlement_id','statement-a').order('kind').range(0,199);
  assert.deepEqual(cost.data,[]);
});

test('cancelling warming prevents further tasks and another workspace cannot start it',async t=>{
  const pending=deferred(),f=fixture(t,{response:()=>pending.promise});
  const operator={id:f.scope.operatorId,workspace_kind:'carrier',carrier_user_id:f.scope.userId};
  const load={id:'load-a',operator_id:operator.id,load_type:'FREIGHT',status:'picked_up'};f.seed('loads',{loads:[load]});
  const denied=warmOperatorReads(f.adapter,{...operator,id:'operator-b'},[load]);
  assert.equal((await denied.done).completed,0);assert.equal(f.state.calls.length,0);
  const warmer=warmOperatorReads(f.adapter,operator,[load]);await until(()=>f.state.calls.length===2);warmer.cancel();
  pending.resolve({data:[],error:null,status:200});
  assert.equal((await warmer.done).cancelled,true);assert.equal(f.state.calls.length,2);
});

test('an explicit denial during warming stops further prefetch and revokes cached access',async t=>{
  const f=fixture(t,{response:async()=>{await delay(5);return {data:null,error:{message:'Unauthorized',status:401},status:401};}});
  const operator={id:f.scope.operatorId,workspace_kind:'carrier',carrier_user_id:f.scope.userId};
  const result=await warmOperatorReads(f.adapter,operator,[]).done;
  assert.equal(result.cancelled,true);assert.equal(f.state.allowed,false);assert.equal(f.state.denials.length,1);
  assert.ok(f.state.calls.length<=2);
});
