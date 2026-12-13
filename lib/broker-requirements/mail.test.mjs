import assert from 'node:assert/strict';
import test from 'node:test';
import {createMicrosoftDocumentImport} from '../email-import/microsoft.js';
const from=address=>({emailAddress:{address}});
test('reads broker email text even without an attachment and ignores other loads/senders',async()=>{
  const calls=[];
  const adapter=createMicrosoftDocumentImport({getAccessToken:async()=>'test-only',fetcher:async(raw,options)=>{
    const url=new URL(raw);calls.push({url,options});
    if(url.pathname.endsWith('/messages'))return Response.json({value:[
      {id:'match',subject:'RE: Load #123456',from:from('tracking@broker.example'),hasAttachments:false},
      {id:'other',subject:'Load #9123456',from:from('tracking@broker.example')},
      {id:'untrusted',subject:'Load #123456',from:from('tracking@broker.example.evil.com')}
    ]});
    assert.ok(url.pathname.endsWith('/match'));
    assert.match(options.headers.Prefer,/outlook.body-content-type="text"/);
    return Response.json({id:'match',subject:'RE: Load #123456',from:from('tracking@broker.example'),uniqueBody:{contentType:'text',content:'Tracking required. Pu#90002'},receivedDateTime:'2026-12-12T00:00:00Z'});
  }});
  const result=await adapter.requirements({loadNumber:'123456',brokerEmail:'dispatch@broker.example'});
  assert.equal(result.sources.length,1);assert.equal(result.sources[0].body,'Tracking required. Pu#90002');
  assert.equal(result.unmatchedSenders,1);
  assert.equal(calls.length,2);
  assert.equal(calls[0].url.searchParams.has('$filter'),false);
});
test('missing unique body and partial search cannot appear fully reviewed',async()=>{
  const adapter=createMicrosoftDocumentImport({getAccessToken:async()=>'test-only',fetcher:async(raw)=>{
    const url=new URL(raw);
    if(url.pathname.endsWith('/messages'))return Response.json({value:[{id:'match',subject:'Load #123456',from:from('ops@broker.example')}],'@odata.nextLink':'https://graph.microsoft.com/next'});
    return Response.json({id:'match',subject:'Load #123456',from:from('ops@broker.example'),uniqueBody:{contentType:'html',content:'<p>Use tracking</p>'}});
  }});
  const result=await adapter.requirements({loadNumber:'123456',brokerEmail:'dispatch@broker.example'});
  assert.equal(result.incomplete,true);assert.equal(result.sources.length,0);
});
