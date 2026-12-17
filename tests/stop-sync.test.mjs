import test from 'node:test';
import assert from 'node:assert/strict';
import {lateStops,unfinished} from '../app/operator/stopSync.js';
import {createOperatorWorkflowQueue} from '../app/operator/operatorWorkflowQueue.js';
test('dispatch deadline and exact proof',()=>{
 for(const [kind,doc] of [['pickup','bol'],['delivery','pod']]){
  const stop={key:'A',kind,terminalProgress:{handledAt:new Date(0).toISOString()}};
  const proof={status:'accepted',kind:doc,stopKey:'A'};
  assert.equal(lateStops([stop],[],299999).length,0);
  assert.equal(lateStops([stop],[{...proof,stopKey:'B'},{...proof,status:'sending'}],300000).length,1);
  assert.equal(lateStops([stop],[proof],300000).length,0);
 }
});
test('hidden reconnect delivers once, then confirms Finish',async()=>{
 const scope={userId:'u',operatorId:'op'},events=new EventTarget(),page=new EventTarget();
 page.hidden=true;
 let connected=false;
 const calls=[];
 const entries=['send','workflow'].map((kind,i)=>({...scope,loadId:'load',stopKey:'A',kind,epoch:'e',
 requestId:'id'+i,action:i?'complete':'',dependencies:i?['id0']:[],state:'pending',payload:{},sequence:i}));
 const queue=createOperatorWorkflowQueue({scope,events,document:page,online:()=>connected,
 authority:{readWorkflowGrant:async()=>({epoch:'e'}),validateWorkflowGrant:async()=>true},
 store:{list:async()=>entries.slice(),acquireLease:async()=>true,releaseLease:async()=>{},
 update:async(_,e,id,c)=>{const i=entries.findIndex(r=>r.requestId===id);return entries[i]={...entries[i],...c};}},
 client:{auth:{getSession:async()=>({data:{session:{user:{id:'u'}}}})},rpc:async(_,a)=>{
 calls.push(a.p_action);return {data:{requestId:a.p_request_id,stop:{key:'A',doneAt:'ok'}}};
 }}});
 queue.register('send',async()=>{calls.push('send');return {status:'accepted'};});
 queue.start();
 try{
  await new Promise(r=>setTimeout(r,20));
  assert.ok(unfinished(entries[1]));
  connected=true;
  events.dispatchEvent(new Event('online'));events.dispatchEvent(new Event('focus'));
  await new Promise(r=>setTimeout(r,50));
  assert.deepEqual(calls,['send','complete']);assert.ok(!unfinished(entries[1]));
 }finally{queue.stop();}
});
