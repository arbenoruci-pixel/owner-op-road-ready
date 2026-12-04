import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {arrivalPods, loadArrivalPodFiles} from '../../app/operator/arrivalPods.js';

const delivery = (number, pods = []) => ({kind:'delivery', key:'stop-' + number, number, pods});
const pod = id => ({id, name:id+'.pdf', original:true, rejected:false});
const first = delivery(1, [pod('one'), pod('extra'), pod('extra'), {...pod('no'), rejected:true}]);
const second = delivery(2, [{...pod('office-only'), original:false}]);
const future = delivery(3, [pod('future')]);
const route = [first, second, future];
const ids = list => list.map(item => item.id);

test('an arrival broker email offers distinct current originals or available earlier deliveries', () => {
  assert.deepEqual(ids(arrivalPods(route, second, 'broker')), ['one','extra']);
  assert.equal(arrivalPods(route, second, 'broker')[0].stopLabel, 'Delivery 1');
  const current = delivery(2, [pod('current'),pod('addendum')]);
  assert.deepEqual(ids(arrivalPods([first,current,future],current,'broker')), ['current','addendum']);
  assert.deepEqual(arrivalPods(route,second,'facility'), []);
  assert.deepEqual(ids(arrivalPods([first,current,future],current,'facility')), ['current','addendum']);
});

test('missing and ambiguous stop identity, private originals, rejected PODs and uncertain destinations stay excluded', () => {
  assert.deepEqual(arrivalPods(route,delivery(8),'broker'), []);
  assert.deepEqual(arrivalPods(route,{...second,kind:'pickup'},'broker'), []);
  assert.deepEqual(arrivalPods(route,second,'unknown'), []);
  assert.deepEqual(arrivalPods([first,second,second],second,'broker'), []);
  assert.deepEqual(arrivalPods([first,delivery(2,[pod('one')]),future],second,'facility'), []);
  assert.deepEqual(arrivalPods([delivery(2,[{id:'legacy',name:'legacy.pdf'}])],second,'broker'), []);
});

const bytes = Buffer.from('%PDF-1.7\nfirst page\nsecond page\n%%EOF');
const metadata = {id:'one',load_id:'load-a',kind:'pod',operator_visible:true,is_ready:true,
  file_name:'Signed delivery.pdf',mime_type:'application/pdf',byte_size:bytes.length,storage_backend:'database',
  sha256:createHash('sha256').update(bytes).digest('hex'),chunk_count:2};
function clientFor({stops=[first], doc=metadata, corrupt=false} = {}) {
  const query = {
    select() { return this; },
    eq() { return this; },
    neq() { return this; },
    in() { return Promise.resolve({data:[doc]}); },
  };
  return {
    from(name) { assert.equal(name,'rr_lease_documents'); return query; },
    async rpc(name, args) {
      if (name === 'rr_lease_driver_route') return {data:stops};
      assert.equal(name,'rr_lease_download_chunk');
      assert.equal(args.p_document_id,doc.id);
      const part = args.p_index === 0 ? bytes.subarray(0,9) : bytes.subarray(9);
      return {data:(corrupt ? Buffer.alloc(part.length) : part).toString('base64')};
    },
  };
}
const selected = [arrivalPods(route,second,'broker')[0]];

test('private original retrieval revalidates the stop, filename, type, byte count and content hash', async () => {
  const [file] = await loadArrivalPodFiles(clientFor(),'load-a',selected);
  assert.equal(file.name,'Signed delivery.pdf');
  assert.equal(file.type,'application/pdf');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  await assert.rejects(loadArrivalPodFiles(clientFor({corrupt:true}),'load-a',selected),/differs/);
});

test('stale, rejected, private or wrong-load POD originals cannot be attached', async () => {
  for (const client of [
    clientFor({stops:[second]}),
    clientFor({stops:[delivery(1,[{...pod('one'),rejected:true}])]}),
    clientFor({stops:[first,delivery(2,[pod('one')])]}),
    clientFor({doc:{...metadata,load_id:'load-b'}}),
    clientFor({doc:{...metadata,operator_visible:false}}),
  ]) await assert.rejects(loadArrivalPodFiles(client,'load-a',selected),/unavailable/);
});
