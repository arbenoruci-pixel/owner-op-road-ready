import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../src/index.js';

const row=(text,x,y,width=.15,height=.022,confidence=.96)=>({text,confidence,box:{x,y,width,height}});
function pass(id,{price='$24.03',extra=[],weak=false,source=id}={}){
  // The OCR reading order puts the right-hand price *before* its aligned label.
  const lines=[row('CUSTOMER RECEIPT',.10,.04,.40),row('Date: 2026-11-19',.10,.12,.30),
    row('$22.25',.56,.602),row('Subtotal',.10,.609),row('$1.78',.59,.678),row('Tax',.10,.689),
    row(price,.56,.755,.16,.025,weak?.65:.96),row('Total',.10,.764,.14,.020),
    row('Paid Visa ending 9278',.10,.85,.45),...extra];
  return {id,source:'existing-phone-ocr',sourceImageId:source,lines};
}
const scan=(...observations)=>readDocument({documentId:'phone-photo',pages:[{id:'p1',observations}]});

test('independent photo passes agree on exactly one price beside each receipt role and retain both original boxes',()=>{
  const result=scan(pass('clean'),pass('original')),fields=result.documents[0].fields;
  assert.equal(fields.total.value,'24.03');assert.equal(fields.subtotal.value,'22.25');assert.equal(fields.tax.value,'1.78');
  assert.equal(fields.amountPaid.value,null);assert.equal(fields.amountDue.value,null);
  const candidate=fields.total.candidates[0];assert.equal(candidate.evidence.length,2);assert.equal(candidate.labelEvidence.length,2);
  for(const e of [...candidate.evidence,...candidate.labelEvidence])assert.ok(resolveEvidence(result,e));
});
test('one geometry pass, duplicated source, or weak second pass leave the price for review',()=>{
  for(const input of [[pass('clean')],[pass('clean'),pass('copy',{source:'clean'})],[pass('clean'),pass('low',{weak:true})]]){
    const total=scan(...input).documents[0].fields.total;
    assert.equal(total.value,null);assert.equal(total.status,'needs_review');
  }
});
test('competing prices, intervening labels, adjacent rows and disagreements cannot supply a receipt total',()=>{
  const changes=[
    {extra:[row('$23.99',.78,.755)]},
    {extra:[row('Balance due',.31,.764)]},
    {extra:[row('member price',.35,.764)]},
    {price:'',extra:[row('$24.03',.56,.790)]}
  ];
  for(const change of changes){
    assert.equal(scan(pass('clean',change),pass('original',change)).documents[0].fields.total.value,null);
  }
  assert.equal(scan(pass('a'),pass('b'),pass('c',{price:'$24.08'})).documents[0].fields.total.value,null);
  const contaminated=scan(pass('a'),pass('b'),pass('c',{extra:[row('$25.99',.77,.755)]})).documents[0].fields.total;
  assert.equal(contaminated.value,null);assert.ok(contaminated.issues.includes('ambiguous_receipt_row'));
});
