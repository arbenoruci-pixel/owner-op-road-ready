import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSmartReading,reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';
import {createAiReaderHandlers} from '../../lib/reader-ai/server.js';

const field=(field,value)=>({field,value,quote:field+' '+value,location:'top',clear:true});
const document=(kind='bol')=>({kind,quality:'readable',mixed:false,delivery:kind==='pod'?'receiver_stamped':'pickup_only',
  fields:[field('bolNumber','EX-1051'),field('shipper','Example Source'),field('consignee','Example Destination'),
    field('documentDate','07/14/2026'),...(kind==='pod'?[field('deliveryDate','07/16/2026')]:[])]});
const schemaError=error=>error.outputIssue==='invalid_schema';

test('optional shipment row failures preserve the independently agreed fields only',()=>{
  for(const kind of ['bol','pod'])for(const key of ['carrier','trailerNumber','weight','totalUnits']){
    const a=document(kind),b=document(kind);
    a.fields.push(field(key,'PRIVATE VALUE'));
    b.fields.push({...field(key,'PRIVATE VALUE'),clear:'true'});
    const before=structuredClone([a,b]);
    assert.throws(()=>validateSmartReading(b),schemaError);
    const result=reconcileSmartReadings(a,b);
    assert.deepEqual([a,b],before);
    assert.equal(result.verified,true);
    assert.deepEqual(result.unresolved,[key]);
    assert.deepEqual(result.fieldIssues,[{field:key,issue:'invalid_schema',passes:[2]}]);
    assert.deepEqual(result.fields.map(row=>row.field),document(kind).fields.map(row=>row.field));
    assert.equal(JSON.stringify(result).includes('PRIVATE VALUE'),false);
  }
});

test('a repeated optional field discards all occurrences without choosing a winner',()=>{
  const a=document(),b=document();
  for(const pass of [a,b])pass.fields.push(field('weight','410 LB'),field('weight','810 LB'));
  const result=reconcileSmartReadings(a,b);
  assert.deepEqual(result.fieldIssues,[{field:'weight',issue:'invalid_schema',passes:[1,2]}]);
  assert.deepEqual(result.unresolved,['weight']);
  assert.equal(result.fields.some(f=>f.field==='weight'),false);
});

test('a field from a different document kind cannot be confirmed or authorize shipment fallback',()=>{
  const a=document(),b=document();
  a.fields.push(field('loadNumber','PRIVATE IDENTIFIER'));
  const result=reconcileSmartReadings(a,b);
  assert.equal(result.verified,false);assert.equal(result.shipmentIdentity.verified,false);
  assert.ok(result.issues.includes('field_scope_uncertain'));
  assert.equal(result.fields.some(r=>r.field==='loadNumber'),false);
  assert.equal(JSON.stringify(result).includes('PRIVATE IDENTIFIER'),false);
});

test('malformed envelopes, required fields, dates, routing keys and empty recovery still fail closed',()=>{
  for(const change of [
    a=>{a.extra='other';},a=>{a.mixed='false';},a=>{a.delivery='signed';},a=>{a.kind='other';},
    a=>{a.quality='unreadable';},a=>{a.fields.push(null);},a=>{a.fields.push(field('untrustedKey','example'));},
    a=>{a.fields=[field('weight',null)];},a=>{a.fields=Array(15).fill(field('weight',null));},
    a=>{a.fields.push(field('poNumber',123));},a=>{a.fields.push(a.fields[0]);},
    ...['bolNumber','shipper','consignee','documentDate','deliveryDate'].map(key=>a=>{a.fields.find(f=>f.field===key).value=null;}),
  ]){
    const a=document('pod');change(a);
    assert.throws(()=>reconcileSmartReadings(a,document('pod')),schemaError);
  }
  const receipt={kind:'receipt',delivery:'none',quality:'readable',mixed:false,fields:[field('merchant','Merchant'),field('total',123)]};
  assert.throws(()=>reconcileSmartReadings(receipt,receipt),schemaError);
});

test('the server resolves an invalid optional row in two provider calls and caches only safe details',async()=>{
  const request=()=>new Request('https://app.test/api/reader/classify',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer synthetic'},
    body:JSON.stringify({operation:'read',image:'data:image/png;base64,iVBORw0KGgo=',text:'',pageNumber:1})});
  let calls=0;
  const api=createAiReaderHandlers({
    env:()=>({READER_AI_ENABLED:'true',READER_AI_GATEWAY_KEY:'synthetic',READER_AI_MODEL:'example/model'}),
    authorize:async()=>'example-account',fetcher:async()=>{
      const pass=document();
      if(++calls===1)pass.fields.push({...field('totalUnits',15),quote:'PRIVATE QUOTE'});
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(pass)}}]});
    },
  });
  for(const cached of [false,true]){
    const response=await api.POST(request()),body=await response.json();
    assert.equal(response.status,200);assert.equal(body.cached,cached);assert.equal(calls,2);
    assert.equal(body.result.fields[0].rawValue,'EX-1051');
    assert.deepEqual(body.result.fieldIssues,[{field:'totalUnits',issue:'invalid_schema',passes:[1]}]);
    assert.ok(!JSON.stringify(body).includes('PRIVATE QUOTE'));
  }
});
