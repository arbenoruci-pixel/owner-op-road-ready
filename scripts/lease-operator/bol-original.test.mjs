import assert from 'node:assert/strict';
import test from 'node:test';
import {brokerOriginal} from '../../lib/rr-lease/bol-review.js';
import {redeemOriginal} from '../../supabase/functions/rr-bol-review-original/worker.js';
import {portalPublicKey} from '../../lib/rr-lease/portal-project.js';

const token = '9aa13350-0123-4123-8123-000000000001';
const post = (body='token='+token) => new Request('https://viewer.example/api/operator/bol/original',{
  method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:'Bearer browser-ignored'},body,
});

test('review gateway passes only the token to the fixed private reader and returns the exact original to the broker', async () => {
  const file = Buffer.from('%PDF-1.7 verified BOL fixture');
  const edge = async (path,init) => {
    assert.equal(path,'https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-bol-review-original');
    assert.equal(init.headers.apikey,portalPublicKey);
    assert.equal(init.headers.Authorization,undefined);
    return redeemOriginal(new Request(path,init),{getKey:()=>'fixture-edge-key',fetcher:async(url,q) => {
      assert.equal(url,'https://ghwkcgczuwctzxsxmqzx.supabase.co/rest/v1/rpc/rr_read_bol_review');
      assert.equal(q.headers.Authorization,'Bearer fixture-edge-key');
      assert.deepEqual(JSON.parse(q.body),{p_token:token});
      return Response.json({mime:'application/pdf',bytes:file.toString('base64'),name:'Ból 7.pdf'});
    }});
  };
  const original = await brokerOriginal(edge)(post());
  assert.equal(original.status,200);
  assert.equal(original.headers.get('content-type'),'application/pdf');
  assert.match(original.headers.get('content-disposition'),/filename\*=UTF-8''B%C3%B3l%207.pdf/);
  assert.equal(original.headers.get('referrer-policy'),'no-referrer');
  assert.match(original.headers.get('cache-control'),/no-store/);
  assert.equal(original.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()),file);
});

test('an expired, changed, unknown or invalid token serves no original; infrastructure errors stay retryable', async () => {
  const deps = {getKey:()=>'fixture',fetcher:async()=>Response.json(null)};
  for (const form of ['token=bad','token='+token+'&doc=other','token='+token+'\n','token='+token+'&token='+token]) {
    const r = await redeemOriginal(post(form),{...deps,fetcher:()=>assert.fail('Invalid token reached database')});
    assert.equal(r.status,404);
  }
  assert.equal((await redeemOriginal(post(),deps)).status,404);
  assert.equal((await redeemOriginal(post(),{...deps,fetcher:async()=>new Response('',{status:503})})).status,503);
  assert.equal((await redeemOriginal(post(),{...deps,fetcher:async()=>Response.json({mime:'image/jpeg',bytes:btoa('wrong bytes')})})).status,404);
  assert.equal((await brokerOriginal(async()=>new Response(null,{status:404}))(post())).status,404);
  assert.equal((await brokerOriginal(async()=>new Response('upstream',{status:403}))(post())).status,503);
});
