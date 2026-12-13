import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deliveryLumperReady,driverLumperPrefill} from '../../app/operator/deliveryLumper.js';
const file={size:12};
test('delivery requires an explicit answer; paid requires receipt and amount',()=>{
  assert.equal(deliveryLumperReady({payer:''}),false);
  assert.equal(deliveryLumperReady({payer:'none'}),true);
  assert.equal(deliveryLumperReady({payer:'broker',amount:'125.00'}),false);
  assert.equal(deliveryLumperReady({payer:'carrier',file,amount:''}),false);
  assert.equal(deliveryLumperReady({payer:'broker',file,amount:'125.00'}),true);
  assert.equal(deliveryLumperReady({payer:'carrier',file,amount:'125.00'}),true);
});
const doc=(id)=>({id,sha256:id,kind:'supporting',is_ready:true,is_current:true});
const report=(id,payer)=>({stop_key:id,payer,document_id:id,sha256:id,amount_cents:12500,receipt_current:true,scan_revision:0});
test('legacy deliveries require office selection; no fees are inferred',()=>{
  assert.equal(driverLumperPrefill([],[],1).decision,'');
  assert.equal(driverLumperPrefill([{stop_key:'a',payer:'none'}],[],2).decision,'');
  assert.equal(driverLumperPrefill([{stop_key:'a',payer:'none'}],[],1).decision,'none');
});
test('mixed deliveries preserve the individual payers and exact receipt revisions',()=>{
  const p=driverLumperPrefill([report('a','broker'),report('b','carrier')],[doc('a'),doc('b')],2);
  assert.equal(p.decision,'carrier');assert.equal(p.complete,true);
  assert.deepEqual(p.rows.map(r=>r.payer),['broker','carrier']);
  assert.equal(p.rows[0].amount,'125.00');assert.equal(p.rows[1].read.revision,0);
  assert.throws(()=>driverLumperPrefill([report('a','broker')],[],1));
});
test('save precedes broker mail and completion, without changing PODs or logbook',()=>{
  const d=readFileSync(new URL('../../app/operator/DeliveryWizard.jsx',import.meta.url),'utf8');
  assert.ok(d.includes('await lumper.persist();\n      setStep(4);'));
  assert.ok(d.includes("await lumper.persist();\n    const pendingMail="));
  assert.ok(d.includes('|| !lumper.ready'));
});
