import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeInput,resolveEvidence} from '../src/input.js';
import {bolCopy} from '../src/bolCopy.js';

const line=(text,x,y,width=.08,confidence=.96)=>({text,box:{x,y,width,height:.01},confidence});
const form=()=>[
  line('STRAIGHT BILL OF LADING - COPY',.08,.02,.35),line("SHIPPER'S NO.",.8,.025),line('0123967',.81,.045,.07),
  line('DATE',.64,.05),line('06/09/2025',.65,.066),line('SHIPPER',.01,.15),line('Demo Foods Inc.',.26,.15,.14),
  line('CONSIGNEE',.5,.15),line('EXAMPLE, OH 12345',.6,.2,.2),line('PACKAGES',.03,.25),
  line('PO# 0091101',.26,.27),line('121',.05,.395),line('TOTAL WEIGHT:',.4,.4,.14),
  line('2,300.40 LBS',.62,.399,.14),line('Receiver Print H Roe Date ---',.2,.46,.3,.46),
  line('P/O MUST APPEAR ON TRUCKERS BILL OF LADING',.16,.68,.57),
  line('PROOF OF DELIVERY MUST ACCOMPANY ALL BILLS FOR PAYMENT',.16,.7,.6),
];
const make=(...passes)=>normalizeInput({documentId:'fixture',pages:[{id:'p',observations:passes.map((lines,i)=>({id:'read'+i,sourceImageId:'scan'+i,lines}))}]}).pages[0];
test('cross-check a numbered shipping copy without asserting a delivery date or a load reference',()=>{
  const page=make(form(),form()),before=structuredClone(page),result=bolCopy(page);
  const {evidence,...fields}=result;
  assert.deepEqual(fields,{shipperNumber:'0123967',destination:'EXAMPLE, OH 12345',shipDate:'2025-06-09',
    shipper:'Demo Foods Inc.',poNumber:'0091101',weight:'2300.40 LB',totalUnits:'121',receiverReview:true});
  for(const key of Object.keys(fields)){
    assert.ok(evidence[key]?.length,key);
    for(const e of evidence[key])resolveEvidence({pages:[page]},e);
  }
  assert.deepEqual(page,before);
});
test('damaged title needs additional context and empty receiver prompts are not delivery marks',()=>{
  const rows=form().slice(1).filter(l=>!l.text.startsWith('Receiver'));
  rows.push(line('“ADING',.09,.01),line('Copy must be filled in',.3,.02),line('Receiver Print Name ____ Date ___',.2,.43));
  assert.equal(bolCopy(make(rows,rows)).receiverReview,false);
  const noTerms=rows.filter(l=>!l.text.includes('TRUCKERS'));
  assert.equal(bolCopy(make(noTerms,noTerms)),null);
  assert.equal(bolCopy(make(rows)),null);
  const duplicate=make(rows,rows);duplicate.observations[1].sourceImageId='scan0';
  assert.equal(bolCopy(duplicate),null);
});
test('keep a strong printed leading zero only with an aligned clipped suffix',()=>{
  const clipped=form();clipped[2]=line('123967',.82,.045,.06,.91);
  const full=form();
  full.splice(1,1,line('SHIPPER',.8,.025,.05),line('SS NO',.854,.02,.04));
  assert.equal(bolCopy(make(full,clipped)).shipperNumber,'0123967');
  clipped[2].box.x=.81;
  assert.equal(bolCopy(make(full,clipped)),null);
  clipped[2]=line('0123968',.81,.045,.07);
  assert.equal(bolCopy(make(full,clipped)),null);
});
test('disagreements never copy fields from another observation or shipment',()=>{
  const rows=form().map(l=>({...l,text:l.text.replace('0091101','0091102').replace('LBS','KG').replace('121','122').replace('06/09','06/10')}));
  const result=bolCopy(make(form(),rows));
  for(const k of ['poNumber','weight','totalUnits','shipDate'])assert.equal(result[k],null,k);
  rows.find(l=>l.text.includes('EXAMPLE')).text='ELSEWHERE, OH 12345';
  assert.equal(bolCopy(make(form(),rows)),null);
});
test('a clipped total label needs a full matching pass, including unit evidence',()=>{
  const rows=form().filter(l=>!l.text.endsWith(' LBS'));
  rows.push(line('409.92',.65,.389),line('2,300.40',.65,.402),line('LBS',.74,.402));
  const damaged=rows.map(l=>({...l,text:l.text.replace('TOTAL WEIGHT','@VAL WEIGHT')}));
  assert.equal(bolCopy(make(rows,damaged)).weight,'2300.40 LB');
  assert.equal(bolCopy(make(damaged,damaged)).weight,null);
  const noUnit=rows.slice(0,-1);
  assert.equal(bolCopy(make(noUnit,noUnit)).weight,null);
});
