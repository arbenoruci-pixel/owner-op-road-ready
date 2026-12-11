import test from 'node:test';
import assert from 'node:assert/strict';
import {operatorAuthReturn,readDeadline,isReadConnectionFailure,isAccessDenied,requireOperatorConnection} from '../../app/operator/operatorRead.js';

test('a stalled workspace read returns control without inventing a saved result',async()=>{
  const start=Date.now();
  await assert.rejects(readDeadline(new Promise(()=>{}),20),error=>error.code==='OPERATOR_READ_TIMEOUT');
  assert.ok(Date.now()-start<1000);
  assert.deepEqual(await readDeadline(Promise.resolve({loads:[]}),100),{loads:[]});
  const denied=Object.assign(Error('Permission denied'),{status:403});
  await assert.rejects(readDeadline(Promise.reject(denied),100),error=>error===denied);
});

test('a timed-out read can settle later without producing a second result',async()=>{
  let rejectLater;
  const late=new Promise((resolve,reject)=>{rejectLater=reject;});
  await assert.rejects(readDeadline(late,10),/taking too long/);
  rejectLater(Error('late network failure'));
  await new Promise(resolve=>setTimeout(resolve,10));
});

test('connection failures permit saved reading while authoritative denial takes precedence',()=>{
  for(const error of [{code:'OPERATOR_READ_TIMEOUT'},{status:0},{status:503},{name:'AbortError'},Error('Failed to fetch')])assert.equal(isReadConnectionFailure(error),true);
  for(const error of [{status:401},{status:403,message:'Network permission denied'},{code:'42501'},Error('JWT expired')]){
    assert.equal(isAccessDenied(error),true);
    assert.equal(isReadConnectionFailure(error),false);
  }
  assert.equal(isReadConnectionFailure(Error('Unexpected response shape')),false);
});

test('authentication return URLs never select a saved account workspace',()=>{
  for(const path of ['/operator/confirm','/operator/confirm/','/operator?code=abc','/operator#access_token=abc','/operator?token_hash=abc','/operator?error_description=expired'])assert.equal(operatorAuthReturn(path),true,path);
  for(const path of ['/operator','/operator?notice=test','/operator#load'])assert.equal(operatorAuthReturn(path),false,path);
});

test('offline business actions fail before reaching the transport',()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  try{
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:false}});
    assert.throws(requireOperatorConnection,error=>error.code==='OPERATOR_OFFLINE');
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true}});
    assert.doesNotThrow(requireOperatorConnection);
  }finally{
    if(previous)Object.defineProperty(globalThis,'navigator',previous);else delete globalThis.navigator;
  }
});
