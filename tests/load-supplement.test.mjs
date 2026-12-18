import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {addLoadSupplement} from '../app/operator/loadSupplement.js';

const jpeg = new File([new Uint8Array([255,216,255,224])],'proof.jpg',{type:'image/jpeg'});
const pdf = new File(['%PDF-1.4\n'],'proof.pdf',{type:'application/pdf'});

test('history files use only the supplement RPC and verify the exact load, category and bytes', async () => {
  for(const [category,file] of [['pod',pdf],['document',pdf],['photo',jpeg],['return_photo',jpeg]]) {
    const calls=[];
    const client={networkClient:{rpc(name,args){
      calls.push(name);
      assert.equal(args.p_load_id,'load');
      assert.equal(args.p_category,category);
      assert.equal(args.p_file_name,file.name);
      assert.equal(args.p_mime,file.type);
      assert.equal(args.p_sha256,createHash('sha256').update(Buffer.from(args.p_base64,'base64')).digest('hex'));
      return {data:{id:'document',load_id:'load',category,sha256:args.p_sha256}};
    }}};
    assert.deepEqual(await addLoadSupplement(client,'load',category,file),['document']);
    assert.deepEqual(calls,['rr_add_load_supplement']);
  }
});

test('photo fields reject PDFs and unknown categories fail before upload', async () => {
  for(const category of ['photo','return_photo'])
    await assert.rejects(addLoadSupplement({},'load',category,pdf),/Choose a photo/);
  await assert.rejects(addLoadSupplement({},'load','invoice',pdf),/document type/);
});

test('wrong, incomplete and denied receipts cannot be reported as saved', async () => {
  for(const changes of [{id:null},{load_id:'other'},{category:'photo'},{sha256:'different'}]) {
    const client={rpc:(name,args)=>({data:{id:'doc',load_id:'load',category:'pod',sha256:args.p_sha256,...changes}})};
    await assert.rejects(addLoadSupplement(client,'load','pod',pdf),/not confirmed/);
  }
  const denied={rpc:()=>({error:{code:'42501'}})};
  await assert.rejects(addLoadSupplement(denied,'load','pod',pdf),/unavailable/);
});
