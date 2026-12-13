import test from 'node:test';
import assert from 'node:assert/strict';
import {rateCandidate,ratePdfEntries,createRateMailIntake} from '../../supabase/functions/_shared/rate-mail-intake.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
const contact=address=>({emailAddress:{address}});
const mail=(subject,extra={})=>({id:'msg-1',subject,receivedDateTime:'2026-12-12T21:00:00Z',hasAttachments:true,
  from:contact('booker@broker.example'),toRecipients:[contact('nartaexpress@hotmail.com')],ccRecipients:[],...extra});
const pdf=(name,extra={})=>({'@odata.type':'#microsoft.graph.fileAttachment',id:'attachment-1',name,contentType:'application/pdf',size:100,isInline:false,...extra});
test('rate tenders and Highway rate confirmations are found without active loads or model calls',async()=>{
  assert.equal(rateCandidate(mail('Load Tender for 258740 (FL to NJ)')).mode,'strong');
  assert.equal(rateCandidate(mail('Scotlynn USA Division Rate Confirmation for order: 1602505',{from:contact('no-reply@highway.com')})).mode,'strong');
  assert.equal(rateCandidate(mail('Load #123456')).mode,'filename');
  assert.equal(rateCandidate(mail('Undeliverable: Rate Confirmation #123456')),null);
  assert.equal(rateCandidate(mail('Invoice for load 123456')),null);
  assert.equal(rateCandidate(mail('Rate Confirmation',{from:contact('docs@nartaexpress.com')})),null);
  assert.equal(rateCandidate(mail('Rate Confirmation',{toRecipients:[contact('different@carrier.example')]})),null);
  const reader=createBrokerMailbox({token:'synthetic',request:async()=>Response.json({value:[mail('Load Tender for 258740')]})});
  const result=await reader.recentScan('2026-12-12T00:00:00Z','2026-12-13T00:00:00Z',[]);
  assert.equal(result.matches.length,0);assert.equal(result.rateMessages.length,1);
});
test('eligible PDF metadata preserves originals and filters unrelated attachments',()=>{
  assert.equal(ratePdfEntries([pdf('booking.pdf')],'strong').length,1);
  assert.equal(ratePdfEntries([pdf('booking.pdf')],'filename').length,0);
  assert.equal(ratePdfEntries([pdf('Rate Confirmation 123.pdf')],'filename').length,1);
  assert.equal(ratePdfEntries([pdf('Invoice.pdf')],'strong').length,0);
  assert.equal(ratePdfEntries([pdf('Rate Confirmation.pdf',{isInline:true})],'strong').length,0);
  assert.equal(ratePdfEntries([pdf('Rate Confirmation.pdf',{size:13*1024*1024})],'strong').length,0);
});
test('read uses the exact provider attachment and rejects changed/incomplete bytes',async()=>{
  const bytes=new TextEncoder().encode('%PDF-1.7\nsynthetic\n%%EOF\n');
  const calls=[];
  const adapter=createRateMailIntake({token:'synthetic',request:async url=>{calls.push(url);return new Response(bytes);}});
  const file={messageId:'mail-id',attachmentId:'attachment-id',size:bytes.length};
  const result=await adapter.read(file);
  assert.deepEqual(result.bytes,bytes);assert.match(result.hash,/^[a-f0-9]{64}$/);
  assert.equal(calls[0],'https://graph.microsoft.com/v1.0/me/messages/mail-id/attachments/attachment-id/$value');
  await assert.rejects(()=>adapter.read({...file,size:bytes.length+1}),/rate_mail_invalid_pdf/);
});
