import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deliveryLumperReady,driverLumperPrefill,saveDeliveryLumper} from '../../app/operator/deliveryLumper.js';
const file={size:12};
test('delivery requires an explicit answer; only carrier payment requires receipt and amount',()=>{
  assert.equal(deliveryLumperReady({payer:''}),false);
  assert.equal(deliveryLumperReady({payer:'none'}),true);
  assert.equal(deliveryLumperReady({payer:'broker'}),true);
  assert.equal(deliveryLumperReady({payer:'broker',amount:'125.00'}),true);
  assert.equal(deliveryLumperReady({payer:'carrier',amount:'125.00'}),false);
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

test('broker selection never uploads a draft receipt or turns into a carrier charge',async()=>{
  const broker={load_id:'L',stop_key:'S',payer:'broker',amount_cents:0,document_id:null};
  let writes=0;
  const client={rpc:async(name,args)=>{
    assert.equal(name,'rr_driver_delivery_lumper_save');
    assert.deepEqual(args,{p_load_id:'L',p_stop_key:'S',p_payer:'broker',p_amount_cents:0,
      p_file_name:null,p_mime:null,p_base64:null,p_sha256:null});
    writes++;
    return {data:broker};
  }};
  for(const form of [{payer:'broker'},{payer:'broker',amount:'693.45',file:{size:321}}])
    assert.deepEqual(await saveDeliveryLumper(client,'L','S',form),broker);
  await assert.rejects(saveDeliveryLumper(client,'L','S',{payer:'carrier'}),/receipt/);
  assert.equal(writes,2);
  assert.deepEqual(driverLumperPrefill([broker],[],1),{rows:[],decision:'broker',complete:true});
  const mixed=driverLumperPrefill([broker,report('b','carrier')],[doc('b')],2);
  assert.equal(mixed.decision,'carrier');
  assert.deepEqual(mixed.rows.map(r=>r.doc.id),['b']);
  assert.throws(()=>driverLumperPrefill([{...broker,payer:'carrier'}],[],1));
  assert.throws(()=>driverLumperPrefill([{...broker,amount_cents:1500}],[],1));
});
test('only We paid displays the amount and receipt controls',()=>{
  const ui=readFileSync(new URL('../../app/operator/DeliveryLumper.jsx',import.meta.url),'utf8');
  const carrier=ui.split("{form.payer==='carrier'&&<>")[1].split('</>}')[0];
  assert.match(carrier,/Receipt amount/);
  assert.match(carrier,/Lumper receipt · Required/);
  assert.match(ui,/Broker paid · No amount or receipt needed/);
});
