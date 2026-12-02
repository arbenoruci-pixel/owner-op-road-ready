import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bolMime, filePickupBol, MAX_BOL_BYTES} from '../../app/operator/pickupBol.js';

test('pickup BOL validation supports mobile files with no MIME and rejects oversize or non-document originals', () => {
  assert.equal(bolMime(new File(['file'],'camera.JPG')), 'image/jpeg');
  assert.equal(bolMime(new File(['file'],'bol.pdf',{type:'application/pdf'})), 'application/pdf');
  assert.equal(MAX_BOL_BYTES,2900000);
  for (const file of [new File([],'empty.pdf'), new File(['text'],'file.txt'),
    new File([new Uint8Array(MAX_BOL_BYTES+1)],'large.png'),new File(['html'],'fake.pdf',{type:'text/html'})]) {
    assert.throws(() => bolMime(file),/Choose a PDF/);
  }
});

test('filing sends the exact selected bytes for the displayed pickup and does not send an email', async () => {
  const bytes = Buffer.from('%PDF-1.7 original BOL');
  const file = new File([bytes],'BOL.pdf');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const calls = [];
  const client = {rpc:async (name, body) => {
    calls.push({name,body});return {data:{id:'doc-a',kind:'bol',load_id:'load-a',sha256:hash}};
  }};
  assert.equal((await filePickupBol(client,'load-a','pickup-2',file,'request-a')).id,'doc-a');
  assert.deepEqual(calls,[{name:'rr_pickup_bol_file',body:{p_load_id:'load-a',p_stop_key:'pickup-2',p_request_id:'request-a',
    p_file_name:'BOL.pdf',p_mime:'application/pdf',p_base64:bytes.toString('base64'),p_sha256:hash}}]);
  const wrongLoad = {rpc:async () => ({data:{id:'doc-b',kind:'bol',load_id:'load-b',sha256:hash}})};
  await assert.rejects(filePickupBol(wrongLoad,'load-a','pickup-2',file,'request-a'), /Could not confirm/);
});
