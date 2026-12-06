import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeInput,resolveEvidence} from '../src/input.js';
import {fieldsForProfile} from '../src/engine.js';
import {withOrderBolFields,orderBolDeliveryNote} from '../src/orderBol.js';

const box=(text,x,y,width=.13,confidence=.95)=>({text,confidence,box:{x,y,width,height:.013}});
function form(i){
  return [
    box('BILL OF LADING',.37,.04,.22),box('04/05/25',.04,.052),
    ...[ [box('Bill f Lading No.: DMO1284',.47,.08,.28,.73)],
      [box('Bill',.47,.08,.035,.7),box('Lading No.: DM01284',.52,.08,.23,.77)],
      [box('Bill pf Lading No.',.47,.08,.14),box('DM01284',.67,.08,.10,.77)] ][i],
    box('Sales Order No.: ORDER-2284',.47,.11,.25),
    box('SHIP FROM',.035,.09),box('Sample Products',.035,.12),box('104 First Ave',.035,.14),
    box(i===2?'[SHIP TO':'SHIP TO',.035,.26),box(i===2?'[Example Store':'Example Store',.035,.29),
    box('105 Center Rd',.035,.31),
    box(i===2?'Cartier Name':'Name',.48,.2,.12,.4),box('SAMPLE FREIGHT',.67,.2),
    box((i===2?'External ':'')+'Document No. 00335111',.49,.23,.29,i===2?.7:.9),
    ...(i===2?[box('Seal No.',.48,.25),box('Trailer No.',.48,.285)]:[]),
    box('914499',.67,.25),box('072',.67,.285),
    box('CUSTOMER ORDER INFORMATION',.29,.42,.35),
    box('Lot No. 41985',.14,.47),box('10/23/2028',.38,.51),box('GRAND TOTAL',.03,.55),
    box('Time: AM',.68,.56),box('Received by',.68,.59,.12,.76),box('xy',.75,.61,.04,.35),
    box("Driver's Signature",.65,.74),box('Shipper Signature',.56,.92),
  ];
}

function page(edit=x=>x){
  return normalizeInput({documentId:'layout',pages:[{observations:[0,1,2].map(i=>({
    id:'pass'+i,sourceImageId:'sample:img'+i,lines:edit(form(i),i)}))}]}).pages[0];
}
const blank=()=>Object.fromEntries(['bolNumber','shipper','consignee','documentDate','trailerNumber','carrier'].map(k=>[k,{value:null,status:'missing',candidates:[]}]));

test('repeated two-column labels recover the parties and equipment in BOL and POD with exact evidence',()=>{
  const p=page(),before=JSON.stringify(p);
  for(const kind of ['bol','pod']){
    const fields=withOrderBolFields(fieldsForProfile([p],kind),[p]);
    for(const [key,value]of Object.entries({shipper:'Sample Products',consignee:'Example Store',trailerNumber:'072',
      sealNumber:'914499',carrier:'SAMPLE FREIGHT',externalDocumentNumber:'00335111'})){
      const f=fields[key];
      assert.equal(f?.status,'supported',key);
      assert.equal(f.value,value,key);
      for(const c of f.candidates)for(const e of [...c.evidence,...(c.labelEvidence||[])])resolveEvidence({pages:[p]},e);
    }
    assert.equal(fields.loadNumber?.value??null,null);
  }
  assert.equal(JSON.stringify(p),before);
});

test('a majority cannot resolve an identifier disagreement or expand a short date',()=>{
  const p=page(),fields=withOrderBolFields(blank(),[p]);
  assert.deepEqual(fields.bolNumber.candidates.map(c=>[c.value,c.evidence.length]),[['DM01284',2],['DMO1284',1]]);
  assert.equal(fields.bolNumber.status,'needs_review');assert.equal(fields.bolNumber.value,null);
  assert.equal(fields.documentDate.value,null);assert.equal(fields.documentDate.candidates[0].rawValue,'04/05/25');
  for(const c of fields.bolNumber.candidates){
    for(const e of c.evidence){assert.equal(e.quote,c.value);resolveEvidence({pages:[p]},e);}
  }
});

test('one read, repeated source, wrong heading, detached number and two pages cannot supply a header',()=>{
  const p=page(),same=structuredClone(p);same.observations.forEach(o=>o.sourceImageId='same');
  for(const pages of [[{...p,observations:[p.observations[0]]}],[same],[p,p],
    [page(lines=>lines.filter(l=>!l.text.startsWith('CUSTOMER ORDER')))],
    [page(lines=>lines.filter(l=>!l.text.includes('Lading No.')))] ]){
    const old=blank();assert.equal(withOrderBolFields(old,pages),old);
  }
});

test('conflicting rows, alternate party names and checked fields are never silently replaced',()=>{
  const p=page((lines,i)=>lines.map(l=>i!==1?l:{...l,text:l.text.replace('Example Store','Example Stores')
      .replace('914499','914498').replace('00335111','100335111').replace('072','702')}));
  const old=blank();old.shipper={status:'confirmed',value:'Human edit',correction:{origin:'human'}};
  const f=withOrderBolFields(old,[p]);
  assert.equal(f.shipper,old.shipper);
  for(const key of ['sealNumber','externalDocumentNumber','trailerNumber','consignee'])assert.ok(!f[key]?.value,key);
});

test('a possible receiver mark requires a receiving block, without inferring delivery from instructions',()=>{
  const p=page(),note=orderBolDeliveryNote(p);
  assert.equal(note.reason,'receiver_area');
  for(const e of note.evidence)resolveEvidence({pages:[p]},e);
  for(const q of [page(lines=>lines.filter(l=>l.text!=='xy')),page(lines=>lines.filter(l=>l.text!=='Received by')),
    page(lines=>[...lines,box('Not received',.68,.67)])])assert.equal(orderBolDeliveryNote(q),null);
});
