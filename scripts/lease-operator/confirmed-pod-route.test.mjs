import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createOperatorLocalClient} from '../../app/operator/operatorLocalClient.js';

const scope={userId:'driver',operatorId:'company'};
const receipt=(id,state='confirmed',loadId='A')=>({...scope,epoch:'session',requestId:id,loadId,stopKey:'receiver',
  kind:'document',state,payload:{purpose:'delivery'},result:state==='confirmed'
    ?{id,kind:'pod',load_id:loadId,is_ready:true,operator_visible:true}:null});
async function waitForCalls(state,count){
  for(let i=0;i<200&&state.calls.length<count;i++)await delay(5);
  assert.equal(state.calls.length,count);
}

function fixture(t){
  const state={user:scope.userId,epoch:'session',allowed:true,online:true,calls:[],pods:[]};
  const store={
    readWorkflowGrant:async()=>({...scope,epoch:state.epoch}),
    validateWorkflowGrant:async(input,epoch)=>state.allowed&&epoch===state.epoch,
    readSnapshot:async(input,kind)=>kind==='loads'?{value:{loads:['A','B'].map(id=>({id,operator_id:scope.operatorId}))}}:null,
    saveSnapshot:async()=>true,
  };
  const client={auth:{},rpc:async(name,args)=>{
    state.calls.push([name,args]);
    const data=[{key:'receiver',pods:structuredClone(state.pods)}];
    await state.hold;
    return {data};
  }};
  const c=createOperatorLocalClient({client,scope,store,session:()=>({user:{id:state.user}}),online:()=>state.online});
  const local=c.operatorLocalFirst;
  const read=id=>Promise.resolve(c.rpc('rr_lease_driver_route',{p_load_id:id}));
  const observe=(entries,busy=true)=>local.observePodReceipts({entries,ready:true,busy});
  t.after(()=>local.stop());
  return {local,observe,read,state};
}

test('only fresh POD confirmations refresh the affected route during replay, coalescing adjacent pages',async t=>{
  const {local,observe,read,state}=fixture(t);
  await read('A');await read('B');
  const old=receipt('old','confirmed','B');
  const first=receipt('first'),second=receipt('second');
  observe([old,receipt('first','pending'),receipt('second','pending')],false);
  observe([old,first,receipt('second','sending')]);
  observe([old,first,second]);
  observe([old,{...first,cleanupDone:true},second]);
  state.pods=[{id:'first'},{id:'second'}];
  await waitForCalls(state,3);await local.waitForRefresh();
  assert.deepEqual((await read('A')).data[0].pods,state.pods);
  assert.deepEqual((await read('B')).data[0].pods,[]);
  await local.waitForRefresh();
  assert.deepEqual(state.calls,['A','B','A'].map(id=>['rr_lease_driver_route',{p_load_id:id}]));
});

test('a pre-upload request cannot consume the receipt refresh',async t=>{
  const {local,observe,read,state}=fixture(t);
  let release;
  state.hold=new Promise(resolve=>{release=resolve;});
  const initial=read('A');
  try{
    await waitForCalls(state,1);
    state.pods=[{id:'original'}];
    observe([receipt('original','sending')]);observe([receipt('original')]);
    await delay(200);
    assert.equal(state.calls.length,1);
  }finally{release();}
  await initial;
  await waitForCalls(state,2);await local.waitForRefresh();
  assert.deepEqual((await read('A')).data[0].pods,state.pods);
});

test('no route read for hydration, other files, idle queues, missing ownership or changed access',async t=>{
  await Promise.all(['hydrated','pickup','foreign','unknown','idle','revoked','signed-out','new-epoch','offline','unmounted'].map(async scenario=>{
    const {observe,state,local}=fixture(t);
    const row=receipt('doc','confirmed',scenario==='unknown'?'unowned':'A');
    if(scenario==='pickup')row.payload.purpose='pickup';
    if(scenario==='foreign')row.operatorId='other';
    if(scenario!=='hydrated')observe([{...row,state:'sending',result:null}]);
    observe([row]);
    if(scenario==='idle')observe([row],false);
    if(scenario==='revoked')state.allowed=false;
    if(scenario==='signed-out')state.user='other';
    if(scenario==='new-epoch')state.epoch='other';
    if(scenario==='offline')state.online=false;
    if(scenario==='unmounted')local.stop();
    await delay(240);await local.waitForRefresh();
    assert.deepEqual(state.calls,[],scenario);
  }));
});

test('the driver route keeps the request start time with the snapshot after an offline restart',async t=>{
  const memory=new Map();
  let now=100,online=true;
  const store={
    readWorkflowGrant:async()=>({...scope,epoch:'session'}),
    validateWorkflowGrant:async()=>true,
    readSnapshot:async(_,key)=>key==='loads'?{value:{loads:[{id:'A',operator_id:scope.operatorId}]}}:memory.get(key),
    saveSnapshot:async(_,key,value)=>{memory.set(key,{value:structuredClone(value),savedAt:now});return true;},
  };
  function open(){
    const client=createOperatorLocalClient({scope,store,online:()=>online,now:()=>now,session:()=>({user:{id:scope.userId}}),
      client:{auth:{},rpc:async()=>{assert.equal(online,true);now=300;return {data:[{key:'receiver',pods:[]}]};}}});
    t.after(()=>client.operatorLocalFirst.stop());
    client.operatorLocalFirst.setRouteProjector((id,route,at)=>route.map(stop=>({...stop,at})));
    return client.rpc('rr_lease_driver_route',{p_load_id:'A'});
  }
  const live=await open();
  assert.equal(live.data[0].at,100);
  assert.ok(!('routeReadAt' in live));
  online=false;
  const offline=await open();
  assert.deepEqual(offline,live);
});
