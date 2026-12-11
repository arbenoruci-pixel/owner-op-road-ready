import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleFuelImport,processFuelWindow} from '../../supabase/functions/rr-fuel-email-import/worker.js';

const owner = 'nartaexpress@hotmail.com', vendor = 'support@mudflapinc.com';
const lease = '11111111-1111-1111-1111-111111111111';
const job = {lease_id:lease,from_at:'2026-12-07T06:00:00Z',through_at:'2026-12-11T02:00:00Z'};
const prefix = 'https://graph.microsoft.com/v1.0/me';
const sender = {emailAddress:{address:vendor}};
const content = [
  'PURCHASE DATE','Mon, December 07, 2026','TRANSACTION ID','T123456789','PURCHASED BY','Sample Buyer','Truck #:','0806',
  'You made a purchase at the following stop:','Test Plaza','1 Test Highway','Test City, NJ 07000',
  'DIESEL #2 WINTERIZED','GALLONS','41.125','PAYMENT METHOD','MASTERCARD •••• 1234','TOTAL CHARGED','$169.45',
].join('\n');
const msg = {id:'receiptA',from:sender,sender,subject:'Your Mudflap receipt for Test Plaza',toRecipients:[{emailAddress:{address:owner}}],
  changeKey:'one',isDraft:false,hasAttachments:true,receivedDateTime:'2026-12-07T19:00:00Z',internetMessageId:'<receipt@vendor.invalid>',
  internetMessageHeaders:[{name:'Authentication-Results',value:'dkim=pass; dmarc=pass action=none header.from=mudflapinc.com; compauth=pass'}],
  body:{contentType:'text',content}};
const pdf = '%PDF-1.7\n1 0 obj\n<<>>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 >>\nstartxref\n29\n%%EOF\n';
assert.equal(pdf.indexOf('xref'),29);
const attachment = {id:'part1',name:'receipt.pdf',contentType:'application/pdf',isInline:false,'@odata.type':'#microsoft.graph.fileAttachment',size:pdf.length+296};
function mock(options={}) {
  const message = {...msg,...options.message};
  const calls = [], urls = [], delays = [];
  const request = async (href,init) => {
    const u = new URL(href);
    assert.equal(u.origin,'https://graph.microsoft.com');
    assert.equal(init.method || 'GET','GET');
    assert.equal(init.redirect,'error');
    assert.match(init.headers.Prefer,/ImmutableId/);
    urls.push(u.href);
    if (options.throttle && urls.length === 1) return new Response('',{status:429,headers:{'Retry-After':options.throttle}});
    if (u.pathname === '/v1.0/me/messages') {
      if (u.searchParams.has('$skiptoken')) return Response.json({value:[message]});
      return Response.json({value:options.rows || [message],...(options.next ? {'@odata.nextLink':options.next}: {})});
    }
    if (u.pathname.endsWith('/attachments/part1/$value')) return new Response(options.pdf ?? pdf);
    if (u.pathname.endsWith('/attachments')) return Response.json({value:options.attachments ?? [attachment]});
    if (u.pathname.endsWith('/messages/'+message.id)) {
      return Response.json(u.searchParams.get('$select') === 'id,changeKey,isDraft' ? {id:message.id,isDraft:false,changeKey:options.finalKey || message.changeKey} : message);
    }
    throw Error('unexpected_route');
  };
  const call = async (name,args) => {calls.push([name,args]); return name === 'rr_office_fuel_record' ? {status:'filed'} : true;};
  return {run:(extra={})=>processFuelWindow({...job,...extra},'dummy-access',call,{request,sleep:async ms=>{delays.push(ms);}}),calls,urls,delays};
}
test('downloads one original, carries identity and payment evidence, follows paginated window and deduplicates replay',async()=>{
  const env = mock({rows:[],next:prefix+'/messages?$skiptoken=more'});
  assert.equal(await env.run({retry_messages:['receiptA']}),1);
  const record = env.calls[0][1].p_receipt;
  assert.equal(env.calls.length,1);
  assert.equal(record.truck,'0806');
  assert.equal(record.amountCents,16945);
  assert.equal(record.byteSize,pdf.length);
  assert.equal(record.sha256,createHash('sha256').update(pdf).digest('hex'));
  assert.equal(Buffer.from(record.data,'base64').toString(),pdf);
  assert.equal(record.sourceRef,'outlook:'+owner+':receiptA:part1');
  assert.equal(record.messageId,'receiptA');
  assert.equal(record.gallons,41.125);
  assert.deepEqual(record.paymentMethod,{brand:'MASTERCARD',last4:'1234'});
  const list = env.urls.map(x=>new URL(x)).find(u=>u.searchParams.has('$filter'));
  assert.match(list.searchParams.get('$filter'),/receivedDateTime ge 2026-12-07.*receivedDateTime lt 2026-12-11/);
});
test('rejects untrusted nextLink and mismatched window; provider error leaves window unadvanced',async()=>{
  await assert.rejects(mock({rows:[],next:'https://external.invalid/v1.0/me/messages?$skip=1'}).run(),/graph_pagination/);
  await assert.rejects(mock({rows:[{...msg,receivedDateTime:job.through_at}]}).run(),/window_mismatch/);
  await assert.rejects(mock({finalKey:'two'}).run(),/message_changed/);
});
test('stores incomplete, multiple and expected-missing PDF as durable reviews with retry locator',async()=>{
  for (const [opts,reason] of [
    [{pdf: pdf.slice(0,-18)},'incomplete_receipt_pdf'],
    [{pdf: pdf.replace('startxref\n29','startxref\n60')},'incomplete_receipt_pdf'],
    [{attachments:[attachment,{...attachment,id:'part2'}]},'ambiguous_receipt_pdf'],
    [{attachments:[]},'missing_receipt_pdf'],
    [{message:{internetMessageHeaders:[]}},'vendor_authentication'],
    [{message:{internetMessageHeaders:[{name:'Authentication-Results',value:'dmarc=fail header.from=mudflapinc.com'}]}},'vendor_authentication'],
  ]) {
    const env=mock(opts);assert.equal(await env.run(),1);
    assert.equal(env.calls.length,1);assert.equal(env.calls[0][0],'rr_office_fuel_review');
    assert.equal(env.calls[0][1].p_message_id,msg.id);assert.equal(env.calls[0][1].p_reason,reason);
  }
});
test('archives a truly body-only original with exact body, provider metadata and wallet format',async()=>{
  const env=mock({message:{hasAttachments:false},attachments:[]});
  await env.run();
  const record=env.calls[0][1].p_receipt;
  assert.equal(record.mime,'application/json');
  const archive=JSON.parse(Buffer.from(record.data,'base64'));
  assert.equal(archive.body.content,content);
  assert.equal(archive.format,'roadready-outlook-receipt-v1');
  assert.equal(archive.internet_message_id,msg.internetMessageId);
  assert.equal(archive.source_ref,record.sourceRef);
  assert.equal(record.sourceRef,'outlook:'+owner+':'+msg.internetMessageId+':body');
});
test('handles short provider throttling and rejects exhausted/long throttling without advancing',async()=>{
  const env=mock({throttle:'1'});await env.run();assert.deepEqual(env.delays,[1000]);
  const held=mock({throttle:'60'});await assert.rejects(held.run(),/graph_throttled/);assert.equal(held.calls.length,0);
});
test('requires a valid one-time ticket claim before requesting delegated credentials',async()=>{
  let calls=0;
  const deps={getEnv:n=>n==='SUPABASE_URL'?'https://ghwkcgczuwctzxsxmqzx.supabase.co':'test',
    request:async u=>{assert.match(u,/rr_office_fuel_claim$/);calls++;return Response.json(null);}};
  const post=ticket=>new Request('https://test.invalid',{method:'POST',body:JSON.stringify({ticket})});
  assert.equal((await handleFuelImport(post('bad'),deps)).status,400);
  assert.equal((await handleFuelImport(post('1'.repeat(64)),deps)).status,403);assert.equal(calls,1);
});
test('reports the exact provider read stage on a transient timeout',async()=>{
  const request=async()=>{throw new DOMException('Request took too long','TimeoutError');};
  await assert.rejects(processFuelWindow(job,'test',async()=>true,{request}), /mail_list_timeout/);
  await assert.rejects(processFuelWindow({...job,retry_messages:['receiptA']},'test',async()=>true,{request}),/receipt_message_timeout/);
});
