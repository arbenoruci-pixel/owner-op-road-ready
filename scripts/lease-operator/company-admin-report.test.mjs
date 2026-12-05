import assert from 'node:assert/strict';
import test from 'node:test';
import {reportImportHandler} from '../../lib/rr-lease/report-api.js';

const account='assistant-office-user',workspace='assigned-company-workspace';
const csv='event type,event id,event date,amount,invoice number,reverses event id\nFUNDING,E1,2026-01-01,500.00,INV1,';

function submit({visible=[{owner_id:workspace}],denied=false,body=csv}={}){
  const calls=[];
  const handler=reportImportHandler('firstline',{
    authFactory:()=>({token:'fixture',client:{
      auth:{async getUser(){return {data:{user:{id:account,email_confirmed_at:'2026-01-01'}}};}},
      async rpc(name){assert.equal(name,'rr_company_my_offices');return {data:visible};},
    }}),
    serviceFactory:()=>({async rpc(name,payload){
      calls.push({name,payload});return denied?{error:{code:'42501'}}:{data:{archived:true}};
    }}),
  });
  const req=new Request('https://fixture.invalid/api/operator/imports/firstline',{method:'POST',body,
    headers:{'Content-Type':'text/csv','x-actor-id':'untrusted','x-company-id':'untrusted'}});
  return handler(req).then(response=>({response,calls}));
}

test('verified office account and authorized workspace accompany parsed reports',async()=>{
  const {response,calls}=await submit();
  assert.equal(response.status,200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,'rr_company_import_report');
  assert.equal(calls[0].payload.p_owner,workspace);
  assert.equal(calls[0].payload.p_actor,account);
  assert.equal(calls[0].payload.p_rows[0].amount_cents,50000);
});
test('unknown or ambiguous company cannot submit; concurrent removal fails closed',async()=>{
  for(const visible of [[],[{id:'a'},{id:'b'}]]){
    const {response,calls}=await submit({visible});
    assert.equal(response.status,403);
    assert.deepEqual(calls,[]);
  }
  assert.equal((await submit({denied:true})).response.status,403);
});
test('an unrecognized report is held with the same verified office identity',async()=>{
  const {response,calls}=await submit({body:'unrecognized'});
  assert.equal(response.status,422);
  assert.equal(calls[0].payload.p_rows,null);
  assert.equal(calls[0].payload.p_actor,account);
});
