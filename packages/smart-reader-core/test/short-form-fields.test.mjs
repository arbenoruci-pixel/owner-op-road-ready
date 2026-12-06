import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../src/index.js';
import {fieldsForProfile} from '../src/engine.js';
import {normalizeInput} from '../src/input.js';
import {shortFormHeader} from '../src/shortFormFields.js';

const row=(text,x,y,width=.16)=>({text,confidence:.94,box:{x,y,width,height:.012}});
function fixture(split=false){
  const title='STRAIGHT BILL OF LADING - SHORT FORM - Original - Not Negotiable';
  const delivery='Deliver to: EXAMPLE STORES INC. HEADQUARTERS';
  return [
    ...(split?[row(delivery,.54,.04,.4),row(title.slice(0,-1)+'o',.05,.04,.45)]:[row(title+' '+delivery,.05,.04,.9)]),
    row('Carrier: '+(split?';':':')+' OTHER / SAMPLE TRUCKING',.05,.13,.24),
    row('Building: A4',.38,.13),row('11/24/2025',.38,.148,.08),
    row('BOL : 003388',.58,.147,.1),row('Shipment: 009999',.79,.15),
    row('Container : 087',.05,.164),row((split?'“':'')+'Company: Example Works Co.(TX) - 00880',.38,.167,.4),
    row('STORE 482 XP MARKET',.09,.204),row('300 SAMPLE RD',.09,.23),row('EXAMPLEVILLE NY 11111',.09,.24),
    row('consignee under 49 CFR 371.10. Carrier further agrees',.66,.30),row('from the',.68,.31),
    row('Example Works Co., Inc., , Shipper, per:',.05,.9,.38),row('DATE RECEIVED: 11/24/2025',.70,.91),
  ];
}
const input=(...reads)=>({documentId:'synthetic-short-form',pages:[{id:'p',observations:reads.map((lines,i)=>({id:'o'+i,sourceImageId:'img'+i,lines}))}]});
const fields=(...reads)=>fieldsForProfile(normalizeInput(input(...reads)).pages,'pod');

test('joined and split short forms preserve the store, legal shipper, shipment, carrier and dated header evidence',()=>{
  for(const split of [true,false]){
    const source=input(fixture(split)),before=JSON.stringify(source),result=readDocument(source);
    const doc=result.documents[0];
    assert.equal(doc.kind,'bol');
    for(const [key,value] of Object.entries({bolNumber:'003388',shipmentNumber:'009999',shipper:'Example Works Co., Inc.',
      consignee:'STORE 482 XP MARKET',carrier:'SAMPLE TRUCKING',trailerNumber:'087',documentDate:'2025-11-24'})){
      assert.equal(doc.fields[key].value,value,key);
      for(const c of doc.fields[key].candidates)for(const e of [...c.evidence,...c.labelEvidence||[]])resolveEvidence(result,e);
    }
    assert.equal(JSON.stringify(source),before);
    assert.equal(doc.canAutoFile,false);
  }
});

test('the shipment label never sets a broker load or a delivery date on the short form',()=>{
  const rows=fixture(),partial=[row('Shipment: 009999',.73,.15)];
  const f=fields(rows,partial);
  assert.equal(f.shipmentNumber.value,'009999');assert.equal(f.loadNumber.value,null);assert.equal(f.deliveryDate.value,null);
  assert.equal(fields([...rows,row('Load: XA-0324',.09,.09)]).loadNumber.value,'XA-0324');
  assert.equal(fields(partial).loadNumber.value,'009999','unrelated profiles retain existing aliases');
});

test('the header requires independent evidence and does not turn a heading mention into a short form',()=>{
  for(const missing of ['BOL :','Company:','Deliver to:','STRAIGHT BILL']){
    const rows=fixture(true).filter(line=>!line.text.includes(missing));
    assert.equal(shortFormHeader(rows),null,missing);
  }
  const rows=fixture();rows[0].text='Attach '+rows[0].text;
  assert.equal(shortFormHeader(rows),null);
});

test('company and corporate delivery heading cannot substitute for shipper and store proof',()=>{
  const rows=fixture().filter(line=>!line.text.includes('Shipper, per:')&&!line.text.includes('SAMPLE RD'));
  const f=fields([...rows,row('Another Vendor LLC, Shipper, per:',.05,.91)]);
  assert.equal(f.shipper.value,null);assert.equal(f.consignee.value,null);
  const conflict=fields(fixture(),fixture().map(line=>({...line,text:line.text.replace('482 XP','321 XP')})));
  assert.ok(conflict.consignee.issues.includes('conflicting_reads'));assert.equal(conflict.consignee.value,null);
});

test('no date guesses, unrelated trailer numbers or maritime container substitutions',()=>{
  const rows=fixture();
  const date=rows.find(line=>line.text==='11/24/2025');
  date.text='04/06/2025';assert.equal(fields(rows).documentDate.value,null);
  date.text='11/24/2025';date.box.y=.25;assert.equal(fields(rows).documentDate.value,null);
  assert.equal(fields([...rows,row('Vessel: Marine',.13,.35)]).trailerNumber.value,null);
  rows.find(line=>line.text.startsWith('Container')).text='Container: ABCD1234567';
  assert.equal(fields(rows).trailerNumber.value,null);
});

test('scanned rules next to headings and labels keep the printed identifier and parties',()=>{
  const noisy=fixture().map(l=>({...l,text:l.text.replace('Original - Not Negotiable Deliver','Original = Not Negotiable _Deliver')
    .replace('BOL :','‘BOL ;').replace('STORE ','‘STORE ').replace('Example Works Co., Inc.', '| Example Works Co., Inc.')}));
  const g=readDocument(input(noisy)).documents[0];
  assert.equal(g.kind,'bol');assert.equal(g.fields.bolNumber.value,'003388');
  assert.equal(g.fields.consignee.value,'STORE 482 XP MARKET');
  assert.equal(g.fields.shipper.value,'Example Works Co., Inc.');
  const other=noisy.map(l=>({...l,text:l.text.replace('003388','003387')}));
  assert.equal(fields(fixture(),other).bolNumber.value,null);
});

test('a partial pass can support the carrier and delivery prompt only for the same numbered short form',()=>{
  const first=fixture();
  first[0].text=first[0].text.replace(' Deliver',' _ Deliver');
  const partial=fixture(true).filter(l=>!l.text.includes('Company:')).map(l=>({...l,text:l.text.replace('BOL :','BOL ;')}));
  partial.push(row('8 Box 450 LB',.12,.48),{...row('J Smith',.1,.66),confidence:.48},
    row('Nov 26th',.43,.66),row("Carrier's liability",.08,.82));
  const group=readDocument(input(first,partial)).documents[0];
  assert.equal(group.deliveryReview?.reason,'possible_delivery_note');
  assert.equal(group.fields.carrier.value,'SAMPLE TRUCKING');
  assert.equal(group.fields.carrier.candidates[0].evidence.length,2);
  assert.equal(readDocument(input(first,partial.map(l=>({...l,text:l.text.replace('003388','003389')})))).documents[0].deliveryReview,undefined);
});
