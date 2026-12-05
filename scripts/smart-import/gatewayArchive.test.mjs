import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {listGatewaySources,readGatewaySourceFile} from './gatewayArchive.js';

const bytes = Buffer.from('Vehicle,Jurisdiction,Miles\r\nFixture,TX,10\r\n');
const digest = createHash('sha256').update(bytes).digest('hex');
const listing = {id:'fixture',original_name:'gateway.csv',source_label:'Example gateway',provenance:'Synthetic attachment',
  period_start:null,period_end:null,reported_at:null,byte_size:bytes.length,sha256:digest};
function fixture({user='owner',read=[{...listing,original_base64:bytes.toString('base64')}],list=[listing],switchAfter=false}={}) {
  const client={auth:{getSession:async()=>({data:{session:{user:{id:user}}}})},rpc:async name=>{
    if(switchAfter) user='another';
    return {data:name==='rr_owner_gateway_sources'?list:read};}};
  return {getClient:async()=>client,activeAccount:()=>'owner'};
}
test('owner opens exact original bytes and reports with unknown dates stay unclassified',async()=>{
  const deps=fixture(), [source]=await listGatewaySources({accountId:'owner'},deps);
  assert.equal(source.periodStart,null); assert.equal(source.periodEnd,null);
  const file=await readGatewaySourceFile({accountId:'owner',source},deps);
  assert.equal(file.name,'gateway.csv');assert.equal(file.type,'text/csv');assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  assert.deepEqual(await listGatewaySources({accountId:'owner'},fixture({list:[]})),[]);
});
test('wrong identity, changed account, or inaccessible original cannot be opened',async()=>{
  const [source]=await listGatewaySources({accountId:'owner'},fixture());
  await assert.rejects(listGatewaySources({accountId:'someone'},fixture()));
  await assert.rejects(listGatewaySources({accountId:'owner'},fixture({user:'driver'})));
  await assert.rejects(listGatewaySources({accountId:'owner'},fixture({switchAfter:true})));
  await assert.rejects(readGatewaySourceFile({accountId:'owner',source},fixture({read:[]})));
  await assert.rejects(readGatewaySourceFile({accountId:'owner',source},fixture({switchAfter:true})));
});
test('hash, metadata and original size must match before returning the file',async()=>{
  const [source]=await listGatewaySources({accountId:'owner'},fixture());
  await assert.rejects(readGatewaySourceFile({accountId:'owner',source},fixture({read:[{...listing,original_base64:Buffer.alloc(bytes.length,2).toString('base64')}]})),/integrity/);
  await assert.rejects(readGatewaySourceFile({accountId:'owner',source:{...source,sha256:'3'.repeat(64)}},fixture()),/listing/);
  await assert.rejects(listGatewaySources({accountId:'owner'},fixture({list:[{...listing,original_name:'../../bad.csv'}]})),/metadata/);
});
