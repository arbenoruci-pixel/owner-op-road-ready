import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {revisedMode} from '../../app/operator/lumperRate.js';
import {lumperRequestMessage,handleLumperRateRequest} from '../../supabase/functions/rr-lumper-rate-request/worker.js';
test('revised total reimburses exactly once or is confirmed already included',()=>{
 assert.equal(revisedMode(582500,570000,12500),'added');
 assert.equal(revisedMode(570000,570000,12500),'included');
 assert.equal(revisedMode(595000,570000,12500),null);
 assert.equal(revisedMode(570000,570000,0),null);
});
test('request names exact load and amount, attaches the receipt to broker',()=>{
 const receipt={name:'Lumper.pdf',contentType:'application/pdf',contentBytes:'AAAA'};
 const m=lumperRequestMessage({id:'b1',load_number:'1602505',amount_cents:12500,delivery_number:'2',recipient:'broker@example.com'},receipt).message;
 assert.match(m.subject,/1602505.*125\.00/);assert.match(m.body.content,/revised rate confirmation including the lumper reimbursement/);
 assert.equal(m.toRecipients[0].emailAddress.address,'broker@example.com');assert.deepEqual(m.attachments,[receipt]);
});
test('untrusted origin cannot trigger any broker email',async()=>{
 const r=await handleLumperRateRequest(new Request('https://example.com',{method:'POST',headers:{origin:'https://example.com'}}),{request:()=>assert.fail('No network')});
 assert.equal(r.status,403);
});
test('saving or reopening the receipt cannot send mail. Preserve invoice approval and revised PDF',()=>{
 const d=readFileSync(new URL('../../app/operator/DeliveryLumper.jsx',import.meta.url),'utf8');
 const w=readFileSync(new URL('../../app/operator/InvoiceWizard.jsx',import.meta.url),'utf8');
 const p=readFileSync(new URL('../../supabase/functions/_shared/invoice-packet-core.js',import.meta.url),'utf8');
 assert.match(d,/await saveDeliveryLumper\(/);
 assert.match(d,/readLumperRate\(/);
 assert.doesNotMatch(d,/requestLumperRate|sendRateRequest|rr-lumper-rate-request/);
 assert.ok(w.includes('approvalDoc&&reportedRowsValid'));
 assert.ok(w.includes('freightCents+extra===rateApproval.total_cents'));
 assert.ok(p.includes('selected.push(revised)'));
});

test('revised total includes each reviewed additional reimbursement and excludes an unsupported increase',()=>{
 assert.equal(revisedMode(591000,550000,38000,3000),'added');
 assert.equal(revisedMode(591000,550000,38000),null);
 assert.equal(revisedMode(626000,550000,38000,3000),null);
 assert.equal(revisedMode(591000,550000,38000,-3000),null);
 assert.equal(revisedMode(553000,550000,38000,3000),null);
});
