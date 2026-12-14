import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {lumperChoiceReady} from '../../app/operator/lumperChoice.js';
test('no invoice can skip an explicit lumper decision',()=>{
  assert.equal(lumperChoiceReady('',0,true),false);
  assert.equal(lumperChoiceReady('',1,true),false);
  assert.equal(lumperChoiceReady('none',0,true),true);
  assert.equal(lumperChoiceReady('none',1,true),false);
});
test('broker paid in POD is valid without a duplicate receipt or invented amount',()=>{
  assert.equal(lumperChoiceReady('broker',0,true),true);
  assert.equal(lumperChoiceReady('broker',1,false),false);
  assert.equal(lumperChoiceReady('broker',1,true),true);
});
test('carrier reimbursement requires verified receipt',()=>{
  assert.equal(lumperChoiceReady('carrier',0,true),false);
  assert.equal(lumperChoiceReady('carrier',1,false),false);
  assert.equal(lumperChoiceReady('carrier',1,true),true);
});
test('wizard starts without a default; broker-paid record-only note is carried into packet',()=>{
  const w=readFileSync(new URL('../../app/operator/InvoiceWizard.jsx',import.meta.url),'utf8');
  const p=readFileSync(new URL('../../supabase/functions/_shared/invoice-packet-core.js',import.meta.url),'utf8');
  assert.ok(w.includes("[lumperDecision,setLumperDecision]=useState('')"));
  assert.ok(w.includes('lumperChoiceReady(lumperDecision,items.length,items.every(reviewed))'));
  assert.ok(w.includes("['broker','Broker paid']"));
  assert.ok(p.includes("charges.lumperDecision==='broker'&&receipts.length===0"));
  assert.ok(p.includes('Lumper paid by broker / No reimbursement requested.'));
});
