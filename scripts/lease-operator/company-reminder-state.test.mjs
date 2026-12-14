import test from 'node:test';
import assert from 'node:assert/strict';
import {reminderStorageKey,reminderKey,readHidden,setHidden} from '../../app/operator/companyReminderState.js';
import {companyToday} from '../../app/operator/companyToday.js';
import {companyDecisions} from '../../app/operator/companyDecisions.js';

const scope=reminderStorageKey('company','owner');
const load={id:'load',operator_id:'operator',load_type:'FREIGHT',status:'closed',load_number:'12345',
  billing_channel:'FIRSTLINE_FACTORED',updated_at:'2026-12-13T12:00:00Z'};
const bill={load_id:load.id,status:'invoiced',source:'outlook',invoice_number:'NEX-12345',
  firstlineDelivery:'pending',invoiced_at:'2026-12-13T12:00:00Z',revision:4};
const now=Date.parse('2026-12-14T12:00:00Z');
function storage(){
  const rows=new Map();
  return {getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
}
function receiptKey(invoice=bill,shipment=load){
  const today=companyToday({operators:[{id:load.operator_id,driver_name:'Sample Driver'}],loads:[shipment],billing:[invoice]},now);
  const issue=companyDecisions(today,[],now).find(i=>i.kind==='firstline-receipt');
  return reminderKey(issue,today.drivers[0]);
}

test('FirstLine reminders stay hidden across refresh for this account and reappear on new evidence',()=>{
  const local=storage(),key=receiptKey();
  assert.deepEqual(setHidden(local,scope,key,true),[key]);
  assert.deepEqual(readHidden(local,scope),[receiptKey()]);
  assert.doesNotMatch(local.getItem(scope),/Driver|NEX-|load|invoice|operator/);
  assert.deepEqual(readHidden(local,reminderStorageKey('company','admin')),[]);
  assert.deepEqual(readHidden(local,reminderStorageKey('other','owner')),[]);
  assert.notEqual(receiptKey({...bill,revision:5}),key);
  assert.notEqual(receiptKey({...bill,invoiced_at:'2026-12-14T09:00:00Z'}),key);
  assert.notEqual(receiptKey(bill,{...load,updated_at:'2026-12-14T10:00:00Z'}),key);
  assert.deepEqual(setHidden(local,scope,key,false),[]);
  assert.equal(local.getItem(scope),null);
});

test('countdown ticks preserve the dismissal while a new stop, schedule or escalation does not',()=>{
  const item={operatorId:'op',loadId:'load',kind:'appointment',stopKey:'one',
    at:'2026-12-14T12:30:00Z',tone:'warning',title:'Pickup in 30 min',detail:'Example yard'};
  const key=reminderKey(item);
  assert.equal(reminderKey({...item,title:'Pickup in 10 min'}),key);
  for(const change of [{stopKey:'two'},{at:'2026-12-15T12:30:00Z'},{tone:'urgent'},
    {operatorId:'other'},{loadId:'next'},{kind:'missing-pod'},{detail:'Changed yard'}])
    assert.notEqual(reminderKey({...item,...change}),key);
  const stop={...item,kind:'stop-workflow:one',action:'Check email status'};
  assert.notEqual(reminderKey({...stop,action:'Verify BOL'}),reminderKey(stop));
  assert.notEqual(reminderKey({...stop,lastConfirmedAt:item.at}),reminderKey(stop));
});

test('updates preserve other hidden reminders, deduplicate and evict oldest entries',()=>{
  const local=storage();
  const ids=Array.from({length:257},(_,i)=>reminderKey({id:'settlement:'+i,kind:'settlement'}));
  for(const id of ids)setHidden(local,scope,id,true);
  assert.deepEqual(readHidden(local,scope),ids.slice(1));
  setHidden(local,scope,ids[1],true);
  assert.deepEqual(setHidden(local,scope,ids[1],false),ids.slice(2));
});

test('corrupt preferences keep alerts visible and blocked storage cannot report a successful save',()=>{
  const local=storage();
  for(const bad of ['{','null','true','{}','[null,42,"invalid"]']){
    local.setItem(scope,bad);
    assert.deepEqual(readHidden(local,scope),[]);
  }
  assert.deepEqual(readHidden(local,reminderStorageKey(null,'viewer')),[]);
  assert.throws(()=>setHidden(local,reminderStorageKey('company',null),receiptKey(),true));
  const error=()=>{throw Error('Storage unavailable');};
  assert.throws(()=>setHidden({...local,setItem:error},scope,receiptKey(),true),/Storage unavailable/);
  assert.throws(()=>setHidden({...local,getItem:error},scope,receiptKey(),true),/Storage unavailable/);
});
