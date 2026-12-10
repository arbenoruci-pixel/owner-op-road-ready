import assert from 'node:assert/strict';
import test from 'node:test';
import {createMailRequest,retryAfterSeconds} from '../../supabase/functions/_shared/mail-request.js';

const url='https://graph.microsoft.com/v1.0/me/sendMail';
const providerId='f599281f-1e52-44bc-a530-633d21a5c427';
const body=JSON.stringify({message:{toRecipients:[{emailAddress:{address:'private@example.invalid'}}],
  subject:'Private load',body:{contentType:'Text',content:'Private code 123456'}},saveToSentItems:true});
const init={method:'POST',headers:{Authorization:'Bearer fixture-private-token','Content-Type':'application/json'},body};

test('accepted submission keeps its exact payload and logs only support correlation data',async()=>{
  const calls=[],logs=[];
  const response=new Response(null,{status:202,headers:{'request-id':providerId,Date:'Thu, 10 Dec 2026 04:00:00 GMT'}});
  const request=createMailRequest({request:async(...args)=>{calls.push(args);return response;},log:value=>logs.push(JSON.parse(value))});
  assert.equal(await request(url,init),response);
  assert.equal(calls.length,1);
  const outgoing=calls[0][1];
  assert.equal(outgoing.body,body);
  assert.equal(outgoing.headers.get('Authorization'),'Bearer fixture-private-token');
  assert.match(outgoing.headers.get('client-request-id'),/^[0-9a-f-]{36}$/);
  assert.equal(outgoing.headers.get('return-client-request-id'),'true');
  assert.equal(outgoing.redirect,'error');
  assert.ok(outgoing.signal instanceof AbortSignal);
  assert.deepEqual(logs,[{event:'roadready_graph_mail',client_request_id:outgoing.headers.get('client-request-id'),
    provider_request_id:providerId,provider_date:'2026-12-10T04:00:00.000Z',http_status:202,outcome:'accepted',retry_after_seconds:null}]);
  assert.doesNotMatch(JSON.stringify(logs),/private|123456|Bearer|Private/);
});

test('every provider attempt has a distinct correlation id and a 429 is never replayed here',async()=>{
  const ids=[],logs=[];
  const request=createMailRequest({request:async(_url,options)=>{ids.push(options.headers.get('client-request-id'));
    return new Response(null,{status:429,headers:{'Retry-After':'900'}});},log:value=>logs.push(JSON.parse(value))});
  assert.equal((await request(url,init)).status,429);
  assert.equal(ids.length,1);
  assert.equal(logs[0].retry_after_seconds,900);
  assert.equal(logs[0].outcome,'rejected');
  await request(url,init);
  assert.notEqual(ids[0],ids[1]);
});

test('a lost provider response records uncertainty and preserves the original error without resending',async()=>{
  const logs=[];let calls=0;
  const failure=Error('fixture-private-token');
  const request=createMailRequest({request:async()=>{calls++;throw failure;},log:value=>logs.push(JSON.parse(value))});
  await assert.rejects(request(url,init),error=>error===failure);
  assert.equal(calls,1);
  assert.equal(logs[0].outcome,'unknown');
  assert.doesNotMatch(JSON.stringify(logs),/fixture-private-token/);
});

test('the login transport times out a pending request and never follows redirects',async()=>{
  const request=createMailRequest({timeoutMs:5,log:()=>{},request:async(_url,options)=>{
    assert.equal(options.redirect,'error');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve(new Response(null,{status:202})),200);
      options.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(options.signal.reason);},{once:true});
    });
  }});
  await assert.rejects(request(url,init),error=>error.name==='TimeoutError');
});

test('token exchange and other calls are bounded without recording credentials or request ids',async()=>{
  let options;const logs=[];
  const request=createMailRequest({request:async(_url,passed)=>{options=passed;return new Response('fixture');},log:value=>logs.push(value)});
  const signal=AbortSignal.abort();
  await request('https://login.microsoftonline.com/consumers/oauth2/v2.0/token',{...init,signal});
  assert.equal(options.signal.aborted,true);
  assert.equal(options.headers,init.headers);
  assert.deepEqual(logs,[]);
});

test('logging errors cannot change an accepted provider result',async()=>{
  const response=new Response(null,{status:202});
  const request=createMailRequest({request:async()=>response,log:()=>{throw Error('log offline');}});
  assert.equal(await request(url,init),response);
});

test('Retry-After supports seconds and server-relative dates without shortening long waits',()=>{
  const response=headers=>new Response(null,{status:429,headers});
  assert.equal(retryAfterSeconds(response({'Retry-After':'600'})),600);
  assert.equal(retryAfterSeconds(response({'Retry-After':'0'})),1);
  assert.equal(retryAfterSeconds(response({'Retry-After':'172800'})),172800);
  assert.equal(retryAfterSeconds(response({'Retry-After':'Thu, 10 Dec 2026 04:30:00 GMT',Date:'Thu, 10 Dec 2026 04:00:00 GMT'}),0),1800);
  for (const invalid of ['not-a-date','-1','1.5','12/11/2026','Fri, 31 Feb 2027 04:00:00 GMT']) {
    assert.equal(retryAfterSeconds(response({'Retry-After':invalid})),null);
  }
  assert.equal(retryAfterSeconds(response({})),null);
});
