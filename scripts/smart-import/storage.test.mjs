import test from 'node:test';
import assert from 'node:assert/strict';
import {parseStatementCsv, previewStatement} from './core.js';
import {commitStatementReview, stageStatementOriginal} from '../../source/src/modules/smart-import/storage.js';

const parsed = () => parseStatementCsv('Date,State,Gallons,Total,Transaction ID\n2026-10-01,IL,100,350,F1', 'Mudflap.csv', {workspaceId: 'sample-owner'});
const review = () => ({file: new File(['source'], 'Mudflap.csv'), fileHash: 'test-hash', context: {workspaceId: 'sample-owner'}, plan: previewStatement(parsed()), snapshot: {serialized: 'initial'}});
const snapshot = () => ({serialized: 'initial', targetKey: 'business', business: {fuel: [], expenses: [], loads: [{id: 'old-load'}]}, ops: {mileageImports: []}});
function dependencies(overrides = {}) {
  const calls = [], output = {};
  return {calls, output, db: {}, lock: async (name, work) => work(), account: () => 'sample-owner', read: snapshot, stage: async () => { calls.push('source'); return {local_id: 'original', statementImportV1: {status: 'staged'}}; }, write: (key, value) => { calls.push('rows'); output[key] = value; }, notify: () => calls.push('notify'), ...overrides};
}
test('source commits before canonical rows; no second fuel ledger is written', async () => {
  const deps = dependencies(), result = await commitStatementReview(review(), deps);
  assert.equal(result.added, 1); assert.deepEqual(deps.calls, ['source', 'rows', 'notify']);
  assert.equal(deps.output.business.fuel.length, 1); assert.equal(deps.output.business.fuel[0].sourceDocumentId, 'original');
  assert.equal(deps.output.business.loads[0].id, 'old-load'); assert.equal(deps.output.business.fuel[0].loadNo, '');
  assert.equal(Object.keys(deps.output).length, 1);
});
test('failure to preserve an original prevents financial writes', async () => {
  const deps = dependencies({stage: async () => { throw Error('source disk full'); }});
  await assert.rejects(commitStatementReview(review(), deps), /disk full/);
  assert.deepEqual(deps.calls, []); assert.deepEqual(deps.output, {});
});
test('a local projection failure does not delete the staged original', async () => {
  let saved = false;
  const deps = dependencies({stage: async () => { saved = true; return {local_id: 'staged-source'}; }, write: () => { throw Error('quota exceeded'); }});
  await assert.rejects(commitStatementReview(review(), deps), /quota/); assert.equal(saved, true);
});
test('a changed post-preview snapshot blocks before staging', async () => {
  const deps = dependencies({read: () => ({...snapshot(), serialized: 'changed'})});
  await assert.rejects(commitStatementReview(review(), deps), /changed after preview/);
  assert.deepEqual(deps.calls, []);
});
test('a concurrent save while storing the source cannot be overwritten', async () => {
  let calls = 0;
  const deps = dependencies({read: () => ({...snapshot(), serialized: ++calls === 1 ? 'initial' : 'other-record-save'})});
  await assert.rejects(commitStatementReview(review(), deps), /changed while saving/);
  assert.deepEqual(deps.calls, ['source']); assert.deepEqual(deps.output, {});
});
test('account changes during source staging stop transaction projection', async () => {
  let accountCalls = 0;
  const deps = dependencies({account: () => ++accountCalls === 1 ? 'sample-owner' : 'other-account'});
  await assert.rejects(commitStatementReview(review(), deps), /account changed/);
  assert.deepEqual(deps.calls, ['source']);
});
test('conflicts block all writes', async () => {
  const input = review(); input.plan.canSave = false;
  const deps = dependencies(); await assert.rejects(commitStatementReview(input, deps), /conflicting/);
  assert.deepEqual(deps.calls, []);
});
test('read-only logbook archives never write business or log state', async () => {
  const input = review(); input.plan = {...input.plan, kind: 'logs', rows: [], added: [], readOnly: true};
  const deps = dependencies({read: () => { throw Error('log archives must not read a financial target'); }});
  const result = await commitStatementReview(input, deps);
  assert.equal(result.readOnly, true); assert.deepEqual(deps.calls, ['source', 'notify']); assert.deepEqual(deps.output, {});
});
test('already-applied duplicate imports make no projection or notification', async () => {
  const input = review(); input.plan = previewStatement(parsed(), parsed().rows);
  const deps = dependencies({stage: async () => ({local_id: 'existing-original', statementImportV1: {status: 'applied'}})});
  const result = await commitStatementReview(input, deps);
  assert.equal(result.added, 0); assert.equal(result.duplicates, 1); assert.deepEqual(deps.calls, []);
});
test('a journal completion failure reports recovery without retrying rows', async () => {
  const deps = dependencies({db: {documents_local: {update: async () => { throw Error('journal write failed'); }}}});
  const result = await commitStatementReview(review(), deps);
  assert.equal(result.added, 1); assert.equal(result.journalPending, true); assert.equal(deps.output.business.fuel.length, 1);
});

test('one original across rolling source selections has separate unit/quarter filings, exact bytes and stable restore IDs', async () => {
  const header='Date,Vehicle,Jurisdiction,Distance (mi),Odometer Start,Odometer End';
  const source=[header,'9/30/2026,228,Illinois,100,1000,1100','10/1/2026,228,Ohio,25,1100,1125','10/1/2026,230,Iowa,10,990,1000'].join('\n');
  const file=new File([source],'ifta_trip_reports.csv'), hash=Buffer.from(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())).toString('hex');
  const documents=new Map(), blobs=new Map();
  const makeTable=(data,primary)=>({get:async key=>data.get(key),add:async value=>{assert.equal(data.has(value[primary]),false);data.set(value[primary],value);}});
  const db={documents_local:makeTable(documents,'local_id'),document_blobs:makeTable(blobs,'local_blob_id'),transaction:async (...params)=>params.at(-1)()};
  async function stage(truck,periodStart,periodEnd) {
    const context={workspaceId:'sample-owner',driverId:'owner'}, parsed=parseStatementCsv(source,file.name,{...context,truck,periodStart,periodEnd});
    return stageStatementOriginal({file,fileHash:hash,plan:previewStatement(parsed),context},db);
  }
  const q3=await stage('228','2026-07-01','2026-09-30'),q4=await stage('228','2026-10-01','2026-12-31'),other=await stage('230','2026-10-01','2026-12-31');
  assert.deepEqual([q3,q4,other].map(value=>value.extracted.transactions[0].miles),[100,25,10]);
  assert.equal(documents.size,3);assert.equal(blobs.size,1);assert.equal(q3.client_document_id,other.client_document_id);
  assert.equal((await stage('228','2026-10-01','2026-12-31')).local_id,q4.local_id);
  assert.equal(await [...blobs.values()][0].blob.text(),source);
});
