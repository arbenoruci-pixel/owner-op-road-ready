import test from 'node:test';
import assert from 'node:assert/strict';
import {extractOperationalQuotes,prepareOperationalRows,applyApprovedPatterns,template} from '../../supabase/functions/_shared/broker-operational.js';
import {analyzeBrokerWatch,revisitBrokerWatch} from '../../supabase/functions/_shared/broker-operational-worker.js';
test('operational requests preserve the exact current values and deduplicate repeated text',async()=>{
 const body='Pu#123456\nPlease send pictures of 3 boxes of produce before departure.\nPlease send pictures of 3 boxes of produce before departure.\nCheck-out time?\nClean bills?\nAny lumper fees?\nThis place is closed.';
 const rows=await prepareOperationalRows('broker.example',body);
 assert.deepEqual(rows.map(x=>x.category),['pickup_ref','count_check','delivery','pod','lumper','delay']);
 assert.match(rows[1].quote,/3 boxes/);
 assert.equal(rows[1].key,(await prepareOperationalRows('broker.example','Please send pictures of 8 boxes of produce before departure.'))[0].key);
});
test('approved memory classifies the current unfamiliar clause without calling the AI',async()=>{
 const body='Please attach the unfamiliar manifest before departure.';
 const rows=await prepareOperationalRows('broker.example',body);
 assert.equal(rows[0].category,'');
 assert.equal(applyApprovedPatterns(rows,{[rows[0].key]:'other'})[0].origin,'learned');
 assert.equal(template('Please attach ref 56789'), 'please attach ref <n>');
 const calls=[];
 const item={loadId:'synthetic',messageId:'msg',brokerEmail:'dispatch@broker.example'};
 await analyzeBrokerWatch({lease:'lease',matches:[],adapter:{operationalSource:async()=>body},portal:'https://example.invalid',request:async()=>{throw Error('unexpected AI request');},
 call:async(name,p)=>{calls.push(name);if(name.endsWith('_queue'))return [item];if(name.endsWith('_memory'))return {[rows[0].key]:'other'};if(name.endsWith('_record')){assert.equal(p.p_items[0].origin,'learned');assert.equal(p.p_items[0].quote,body);return true;}throw Error('unexpected RPC');}});
 assert.deepEqual(calls,['rr_broker_operational_queue','rr_broker_operational_memory','rr_broker_operational_record']);
});
test('office corrections override background heuristics while preserving current facts and broker scope',async()=>{
 const body='Please send the invoice for the lumper fee of $85.';
 const rows=await prepareOperationalRows('broker.example',body);
 assert.equal(rows[0].category,'lumper');
 const memory={[rows[0].key]:'billing'};
 const corrected=applyApprovedPatterns(rows,memory);
 assert.deepEqual(corrected,[{...rows[0],category:'billing',origin:'learned'}]);
 assert.equal(rows[0].category,'lumper');
 const next=await prepareOperationalRows('broker.example','Please send the invoice for the lumper fee of $125.');
 assert.equal(next[0].key,rows[0].key);
 assert.equal(applyApprovedPatterns(next,memory)[0].quote,'Please send the invoice for the lumper fee of $125.');
 assert.equal(applyApprovedPatterns(next,memory)[0].category,'billing');
 const other=await prepareOperationalRows('other-broker.example',body);
 assert.notEqual(other[0].key,rows[0].key);
 assert.deepEqual(applyApprovedPatterns(other,memory),other);
 assert.deepEqual(applyApprovedPatterns(rows,{[rows[0].key]:'send_email'}),rows);
 assert.deepEqual(applyApprovedPatterns(rows,Object.create(memory)),rows);
 const calls=[];
 await analyzeBrokerWatch({lease:'lease',matches:[],adapter:{operationalSource:async()=>body},portal:'https://example.invalid',request:async()=>{throw Error('unexpected AI request');},
  call:async(name,p)=>{calls.push(name);if(name.endsWith('_queue'))return [{loadId:'synthetic',messageId:'corrected',brokerEmail:'dispatch@broker.example'}];if(name.endsWith('_memory'))return memory;if(name.endsWith('_record')){assert.deepEqual(p.p_items,corrected);return true;}throw Error('unexpected RPC');}});
 assert.deepEqual(calls,['rr_broker_operational_queue','rr_broker_operational_memory','rr_broker_operational_record']);
});
test('a later reviewed correction replaces prior learned and model categories',()=>{
 const rows=[{key:'a'.repeat(64),quote:'Please confirm appointment 123.',category:'appointment',origin:'learned'},
  {key:'b'.repeat(64),quote:'Please confirm appointment 456.',category:'appointment',origin:'ai'}];
 assert.deepEqual(applyApprovedPatterns(rows,Object.fromEntries(rows.map(r=>[r.key,'updates']))),rows.map(r=>({...r,category:'updates',origin:'learned'})));
});
test('stored patterns are claimed before AI; invalid output never becomes an instruction',async()=>{
 const key='a'.repeat(64),quote='Please attach unfamiliar manifest before departure.',batchId='00000000-0000-4000-8000-000000000001';
 const run=async(suggestions)=>{
  const calls=[];let saved;
  await revisitBrokerWatch({lease:'lease',portal:'https://example.invalid',request:async(url,opts)=>{calls.push('provider');assert.equal(JSON.parse(opts.body).clauses[0].text,template(quote));return Response.json({suggestions});},
   call:async(name,p)=>{calls.push(name);if(name.endsWith('_replay'))return 1;if(name.endsWith('_candidates'))return [{key,quote}];if(name.endsWith('_claim')){assert.deepEqual(p.p_keys,[key]);return {ticket:'b'.repeat(64),batchId};}if(name.endsWith('_finish')){saved=p.p_suggestions;return true;}throw Error('unexpected RPC');}});
  return {calls,saved};
 };
 const ok=await run({0:'other'});assert.deepEqual(ok.saved,{[key]:'other'});assert.deepEqual(ok.calls,['rr_broker_pattern_replay','rr_broker_pattern_candidates','rr_broker_pattern_claim','provider','rr_broker_pattern_finish']);
 assert.equal((await run({0:'send_email'})).saved,undefined);
});
test('boilerplate is excluded and conditional product photo requests remain review evidence',()=>{
 const rows=extractOperationalQuotes('Latest message fromAI\nLatest message fromDrivervia SMS\nIf you do not want to receive these emails, please update your notification settings from Settings > Profile.\nIf not, please send pics of 2 boxes of tomatoes with the lids off before you roll out.');
 assert.equal(rows.length,1);assert.equal(rows[0].category,'count_check');assert.match(rows[0].quote,/^If not/);
});
test('no new pattern means no paid request even when memory is replayed',async()=>{
 let calls=0;await revisitBrokerWatch({lease:'lease',portal:'https://example.invalid',request:async()=>{throw Error('unexpected paid request');},call:async name=>{calls++;if(name.endsWith('_replay'))return 1;if(name.endsWith('_candidates'))return [];throw Error('unexpected RPC');}});assert.equal(calls,2);
});
test('invalid source does not become an instruction',async()=>{
 assert.equal(extractOperationalQuotes('Hello!\nThank you.\nView conversation\nhttps://example.invalid').length,0);
});

test('full current message reaches source record even when extraction drops a mixed request',async()=>{
 for(const body of ["Please provide driver's name.","Please provide driver's name.\nAlso his phone number?","Please provide driver's name.\nNever mind, do not send it.","> Please provide driver's name."]){
  let saved;
  await analyzeBrokerWatch({lease:'lease',matches:[],adapter:{operationalSource:async()=>body},
   call:async(name,p)=>{if(name.endsWith('_queue'))return [{loadId:'synthetic',messageId:'full-source',brokerEmail:'dispatch@broker.example'}];if(name.endsWith('_memory'))return {};if(name.endsWith('_record')){saved=p;return true;}throw Error('unexpected RPC');}});
  assert.equal(saved.p_body,body);
 }
 const rows=extractOperationalQuotes("Please provide driver's name.\nAlso his phone number?");
 assert.equal(rows.length,1); // Proves the lossy clause list cannot authorize a send.
});
