import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedOriginalsToPrune} from '../../app/operator/pendingStopDocuments.js';
import {installOperatorWorkflowRetention} from '../../app/operator/operatorWorkflowRetention.js';

const day=86400000,now=Date.parse('2026-12-11T18:00:00Z');
const original=(id,overrides={})=>({key:id,loadId:'closed',ready:true,synced:true,serverDocument:{id:'server-'+id},sha256:'a'.repeat(64),
  byteSize:100,originalByteSize:0,createdAt:now-3*day,syncedAt:now-2*day,...overrides});
const select=(rows,options={})=>confirmedOriginalsToPrune(rows,{now,eligibleLoadIds:['closed'],...options}).map(row=>row.key);

test('acknowledged original count and exact plus prepared byte budgets retain the newest completed-load previews',()=>{
  const rows=Array.from({length:101},(_,i)=>original(String(i).padStart(3,'0'),{syncedAt:now-2*day+i}));
  assert.deepEqual(select(rows),['000']);
  assert.deepEqual(select([original('prepared',{byteSize:100,originalByteSize:200}),original('newest',{syncedAt:now-day-1000})],{maxBytes:350}),['prepared']);
});

test('unconfirmed files, reservation-only records, active loads and pending command dependencies are never pruned',()=>{
  const rows=[original('pending',{synced:false}),original('reservation',{serverDocument:{reservationId:'reserved'}}),
    original('unready',{ready:false}),original('other-load',{loadId:'active'}),original('pending-send')];
  assert.deepEqual(select(rows,{maxFiles:0,maxBytes:0,protectedLoadIds:['closed']}),[]);
  assert.deepEqual(select(rows.slice(0,4),{maxFiles:0,maxBytes:0}),[]);
});

test('a recent acknowledgement or active preview protects an old original even above the target budget',()=>{
  const rows=[original('recent-ack',{createdAt:now-40*day,syncedAt:now-3600000}),
    original('open-preview',{createdAt:now-40*day,syncedAt:now-35*day,lastUsedAt:now-1000}),
    original('expired',{createdAt:now-40*day,syncedAt:now-35*day})];
  assert.deepEqual(select(rows,{maxFiles:0,maxBytes:0}),['expired']);
  assert.deepEqual(select([rows[2]]),['expired']);
});

test('retention requires a delivered load and every stop acknowledged with its original route and driver basis',async()=>{
  let maintenance,call;
  installOperatorWorkflowRetention({registerMaintenance(fn){maintenance=fn;return()=>{};}},{
    cache:{async readSnapshot(scope,kind){
      if(kind==='loads')return {value:{loads:[
        {id:'closed',operator_id:'operator',status:'delivered'},
        {id:'pending',operator_id:'operator',status:'delivered'},
        {id:'active',operator_id:'operator',status:'picked_up'},
        {id:'changed',operator_id:'operator',status:'delivered'},
        {id:'rejected',operator_id:'operator',status:'delivered'},
      ]}};
      return {value:[{key:'pickup',doneAt:'server-time',workflowRouteVersion:'route',workflowDriverVersion:'driver'},
        {key:'delivery',workflowRouteVersion:kind==='route:changed'?'new-route':'route',workflowDriverVersion:'driver',
          ...(kind==='route:rejected'?{pods:[{rejected:true}]}:{})}]};
    }},
    documents:{async pruneConfirmed(scope,options){call={scope,options};}},
  });
  const entries=['closed','pending','active','changed','rejected'].map(loadId=>({loadId,stopKey:'delivery',kind:'workflow',action:'complete',state:'confirmed',
    payload:{routeVersion:'route',driverVersion:'driver'},result:{doneAt:'server-time'}}));
  await maintenance({scope:{userId:'user',operatorId:'operator'},entries,protectedLoadIds:['pending'],isCurrent:async()=>true});
  assert.deepEqual(call.options.eligibleLoadIds,['closed']);assert.deepEqual(call.options.protectedLoadIds,['pending']);
});

test('an unmounted or revoked workspace never runs acknowledged-original cleanup',async()=>{
  let maintenance,reads=0;
  installOperatorWorkflowRetention({registerMaintenance(fn){maintenance=fn;return()=>{};}},{cache:{readSnapshot(){reads++;throw Error('Unexpected read');}}});
  await maintenance({scope:{userId:'user',operatorId:'operator'},entries:[],protectedLoadIds:[],isCurrent:async()=>false});
  assert.equal(reads,0);
});

test('completed synced BOL cache releases immediately; POD, pending and protected originals stay',()=>{
  const bol=original('bol',{category:'bol',serverDocument:{id:'server-bol',kind:'bol'},createdAt:now,syncedAt:now});
  const pod=original('pod',{category:'pod',serverDocument:{id:'server-pod',kind:'pod'},createdAt:now,syncedAt:now});
  assert.deepEqual(select([bol,pod],{purgeCompletedBol:true}),['bol']);
  assert.deepEqual(select([bol,pod],{purgeCompletedBol:true,protectedLoadIds:['closed']}),[]);
  assert.deepEqual(select([{...bol,synced:false},pod],{purgeCompletedBol:true}),[]);
  assert.deepEqual(select([{...bol,serverDocument:{reservationId:'reserved'}},pod],{purgeCompletedBol:true}),[]);
});
