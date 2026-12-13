import test from 'node:test';
import assert from 'node:assert/strict';
import {extractOperationalQuotes,prepareOperationalRows,applyApprovedPatterns,template} from '../../supabase/functions/_shared/broker-operational.js';
import {analyzeBrokerWatch} from '../../supabase/functions/_shared/broker-operational-worker.js';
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
test('background AI only classifies unknown evidence; rejects invalid categories and preserves the quote',async()=>{
 const body='Please attach the unfamiliar manifest before departure.';
 const item={loadId:'synthetic',messageId:'msg',brokerEmail:'dispatch@broker.example'};
 const invoke=async(suggestions)=>{
  let saved;
  await analyzeBrokerWatch({lease:'lease',matches:[],adapter:{operationalSource:async()=>body},portal:'https://example.invalid',
   request:async(url,opts)=>{assert.equal(url,'https://example.invalid/api/broker-watch-ai');assert.equal(JSON.parse(opts.body).clauses.length,1);return Response.json({suggestions});},
   call:async(name,p)=>{if(name.endsWith('_queue'))return [item];if(name.endsWith('_memory'))return {};if(name.endsWith('_issue'))return 'a'.repeat(64);if(name.endsWith('_record')){saved=p.p_items;return true;}throw Error('unexpected RPC');}});
  return saved[0];
 };
 assert.equal((await invoke({0:'other'})).origin,'ai');
 const invalid=await invoke({0:'send_email'});assert.equal(invalid.origin,'unclassified');assert.equal(invalid.quote,body);
});
test('invalid source does not become an instruction',async()=>{
 assert.equal(extractOperationalQuotes('Hello!\nThank you.\nView conversation\nhttps://example.invalid').length,0);
});
