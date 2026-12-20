import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTqlPair,inboxView,referenceOnly,reviewSummary} from '../../app/operator/rateMailReview.js';

test('approved mail stays out of the actionable count after a refresh with supporting files',()=>{
  const support={id:'info',name:'Carrier Info Sheet PO 123456.pdf',mailClass:'supporting'};
  const fresh={enabled:true,files:[],supporting:[support],total:0,reviewCount:0};
  assert.equal(inboxView({enabled:true,files:[{autoState:'review',reason:'existing_load'}]}).status,'1 to review');
  assert.deepEqual(inboxView(fresh),{rows:[],total:0,status:'Up to date'});
  assert.equal(inboxView(fresh,'offline').status,'Retry');
  assert.equal(referenceOnly(support),true);
  assert.match(reviewSummary(support).reason,/Supporting PDF/);
});

test('unmatched sheets stay in review and existing loads cannot reach auto-fill',()=>{
  const sheet={name:'Carrier_Info_Sheet_PO_123456.pdf',mailClass:'sheet_review'};
  const rate={name:'Carrier_RateCon_PO_123456.pdf',mailClass:'rate'};
  const view=inboxView({enabled:true,files:[rate,sheet]});
  assert.equal(view.status,'1 to review');
  assert.equal(view.total,2);
  assert.equal(view.rows[0],sheet);
  for(const row of [sheet,{name:sheet.name},{...rate,reason:'existing_load'},{...rate,reason:'revised_or_cancelled'}]){
    assert.equal(referenceOnly(row),true);
  }
  assert.equal(referenceOnly(rate),false);
  assert.equal(referenceOnly({...rate,reason:'driver_unclear'}),false);
});

test('TQL pairing instructions require two relevant attachments from the same mail',()=>{
  const one={id:'1',sender:'agent@tql.com',subject:'Rate confirmation',receivedAt:'2026-12-01T11:00:00Z'};
  const two={...one,id:'2'};
  assert.equal(hasTqlPair([one,two]),true);
  assert.equal(hasTqlPair([one]),false);
  assert.equal(hasTqlPair([one,{...two,mailClass:'supporting'}]),false);
  assert.equal(hasTqlPair([one,{...two,receivedAt:'2026-12-01T11:00:01Z'}]),false);
  assert.equal(hasTqlPair([one,two].map(r=>({...r,sender:'agent@other.example'}))),false);
});

test('a round trip displays intermediate stops without manufacturing missing locations',()=>{
  const fields={pickup_address:'A',delivery_address:'A',steps:[
    {kind:'pickup',address:'A'},{kind:'delivery',address:'B'},{title:'Instructions'}, {kind:'delivery',address:'A'}
  ]};
  const summary=()=>reviewSummary({extracted:{fields}}).route;
  assert.equal(summary(),'A → B → A');
  fields.steps[1].address='';
  assert.match(summary(),/3 stops/);
  delete fields.steps;
  assert.match(summary(),/Check intermediate stops/);
  fields.delivery_address='C';
  assert.equal(summary(),'A → C');
});
