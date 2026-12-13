import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const wizard=readFileSync(new URL('../../app/operator/InvoiceWizard.jsx',import.meta.url),'utf8');
const packet=readFileSync(new URL('../../app/operator/InvoicePacket.jsx',import.meta.url),'utf8');
test('three explicit steps; receipt selection never skips Next',()=>{
  assert.ok(wizard.includes('chosenStep??1'));
  assert.ok(wizard.includes('onClick={()=>move(2)}>Next'));
  assert.ok(wizard.includes('onClick={()=>move(3)}>Next'));
  assert.ok(!wizard.includes('apply(items).every(reviewed))move(3)'));
  assert.ok(!wizard.includes('move(valid?3:2)'));
});
test('send directly on the owner action; corrected previews require an explicit action',()=>{
  assert.ok(packet.includes('if(viewed||!needsReview)void submit(true)'));
  assert.ok(packet.includes('Done · Send to FirstLine'));
  assert.ok(!packet.includes('Continue to confirmation'));
  assert.ok(!packet.includes('>Confirm send</button>'));
  assert.ok(packet.includes('await checkCurrent(client,load,draft,packet)'));
  assert.ok(packet.includes('await sendInvoice(client,load,draft,packet,charges)'));
  assert.ok(packet.includes("if(result==='stale')setNotice"));
});
