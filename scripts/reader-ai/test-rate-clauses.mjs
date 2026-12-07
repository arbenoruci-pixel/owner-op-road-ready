import test from 'node:test';
import assert from 'node:assert/strict';
import * as reader from '../../lib/reader-ai/extraction.js';
import * as installedReader from '../scanner-clear/extraction.js';
import {createAiReaderHandlers,EXTRACTION_PROMPT} from '../../lib/reader-ai/server.js';

const kind='rate_confirmation',sourceImageId='doc:p2:original';
const quote=(field,rawValue)=>({field,rawValue,quote:rawValue,location:'middle'});
const clauses=[
  quote('stopDetail','Delivery 2: 200 Sample Street, Example, IL 60601'),
  quote('stopDetail','Delivery 3: 300 Sample Street, Example, IL 60601'),
  quote('specialInstructions','Keep refrigerated at 37 F.'),
  quote('feeTerms','Detention: $70/hr after 2 hours with signed times.'),
];
const fields=[...new Set(clauses.map(c=>c.field))];
const text=clauses.map(c=>c.quote).join('\n');
const body={operation:'extract',kind,fields,text,image:'data:image/jpeg;base64,/9j/2Q==',pageNumber:2};
const request=data=>new Request('https://test.invalid/api/reader/classify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
const result=(candidates=clauses)=>({kind,quality:'readable',candidates});
const env=()=>({READER_AI_ENABLED:'true',READER_AI_GATEWAY_KEY:'synthetic',READER_AI_MODEL:'synthetic/model'});
function harness(candidates=clauses){
  const calls=[];
  const {POST}=createAiReaderHandlers({env,authorize:async()=>'synthetic-user',fetcher:async(_url,options)=>{
    calls.push(JSON.parse(options.body));
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result(candidates))}}]});
  }});
  return {calls,post:(data={})=>POST(request({...body,...data}))};
}

test('rate clauses require approval and opt-in, and do not change legacy prompts or shared schemas',async()=>{
  const {POST}=createAiReaderHandlers({env,fetcher:()=>assert.fail('signed-out request must never reach provider')});
  assert.equal((await POST(request(body))).status,401);
  const {calls,post}=harness();
  assert.equal((await post({kind:'bol'})).status,400);
  assert.equal(calls.length,0);
  const response=await post();
  assert.equal(response.status,200);
  const {result:advisory}=await response.json();
  assert.equal(advisory.candidates.length,4);
  assert.equal(advisory.verified,false);assert.equal(advisory.canAutoFile,false);assert.equal(advisory.requiresReview,true);
  const payload=calls[0],schema=payload.response_format.json_schema.schema;
  assert.deepEqual(schema.properties.candidates.items.properties.field.enum,fields);
  assert.deepEqual(schema.properties.kind.enum,[kind]);
  assert.match(payload.messages[0].content,/exact same text for rawValue and quote/);
  assert.equal(schema.properties.candidates.maxItems,8);
  const legacy=harness([{field:'loadNumber',rawValue:'TEST-100',quote:'Load #: TEST-100',location:'top'}]);
  assert.equal((await legacy.post({fields:['loadNumber'],text:'Load #: TEST-100'})).status,200);
  assert.equal(legacy.calls[0].messages[0].content,EXTRACTION_PROMPT);
  assert.deepEqual(legacy.calls[0].response_format.json_schema.schema,reader.AI_EXTRACTION_PROVIDER_SCHEMA);
  const oldFields=reader.AI_EXTRACTION_PROVIDER_SCHEMA.properties.candidates.items.properties.field.enum;
  assert.ok(fields.every(key=>!oldFields.includes(key)));
});

test('unrequested, altered, multiline, invented and overlong clauses fail before caching or use',async()=>{
  for(const proposal of [
    {...clauses[3],rawValue:'$70/hr'},
    quote('feeTerms','Detention $900/hr'),quote('stopDetail',text.split('\n').slice(0,2).join('\n')),
    quote('specialInstructions','x'.repeat(181)),
  ]){
    const response=await harness([proposal]).post();
    assert.equal(response.status,502);assert.equal((await response.json()).error,'invalid_ai_result');
  }
  assert.equal((await harness([clauses[3]]).post({fields:['loadNumber']})).status,502);
});

for(const [name,api] of [['source',reader],['scanner installer',installedReader]]){
  test(name+' requires a verbatim non-AI line on the original page and retains review controls',()=>{
    const observation={id:'text',source:'pdf-text-layer',sourceImageId,lines:clauses.map((c,i)=>({id:'l'+i,text:c.quote}))};
    const page={id:'p2',number:2,observations:[observation]};
    const context={documentId:'doc',groupId:'group',page,sourceImageId,model:'synthetic/model',imageHash:'a'.repeat(64),fields,allowVisual:true};
    assert.deepEqual(api.extractionFields(kind,fields),fields);
    assert.deepEqual(api.extractionFields('pod',fields),[]);
    const admitted=api.admitAiExtractionCandidates(result(),context);
    assert.deepEqual(admitted.rejected,[]);assert.equal(admitted.candidates.length,4);
    for(const [i,c] of admitted.candidates.entries()){
      assert.equal(c.rawValue,clauses[i].quote);
      assert.equal(c.status,'needs_review');assert.equal(c.canAutoFile,false);assert.equal(c.verified,false);assert.equal(c.requiresReview,true);
      const [e]=c.provenance.evidence;
      assert.equal(e.sourceLinkVerified,true);assert.equal(e.semanticVerified,false);
      assert.equal(e.pageNumber,2);assert.equal(e.sourceImageId,sourceImageId);assert.equal(e.lineId,'l'+i);
    }
    for(const bad of [{...observation,source:'ai'},{...observation,sourceImageId:'doc:p2:crop'},{...observation,lines:[]}]){
      const other={...page,observations:[bad,{id:'original',source:'source-image',sourceImageId,lines:[]}]};
      const {candidates,rejected}=api.admitAiExtractionCandidates(result(),{...context,page:other});
      assert.deepEqual(candidates,[]);assert.equal(rejected.length,4);
    }
    const {quote,...link}=admitted.candidates[3].provenance.evidence[0];
    const {sourceLinkVerified,semanticVerified,...ids}=link;
    const altered={kind,candidates:[{field:'feeTerms',rawValue:'$70/hr',evidence:[{...ids,quote}]}]};
    assert.throws(()=>api.validateAiExtraction(altered,{documentId:'doc',pages:[page],model:context.model}),/invalid_ai_extraction/);
  });
}
