import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arrivalContact} from '../../app/operator/arrivalContact.js';
import {companyLoadDraft,dispatchChanges} from '../../app/operator/companyLoadEdit.js';
import {dispatchDraft} from '../../app/operator/companyRateDispatch.js';
import {reviewedDriverSteps} from '../../app/operator/step3Actions.js';

const driver={id:'driver',driver_user_id:'active',workspace_kind:'leased',carrier_user_id:'owner'};
function assignment(){
  const form=new FormData();
  for(const [key,value] of Object.entries({operatorId:driver.id,broker:'Broker',brokerEmail:'broker@example.test',
    gross:'1800',loadNumber:'SYNTHETIC',pickup:'1 Example Way, Chicago, IL 60601',extra4:'2 Example St, Madison, WI 53703',
    delivery:'3 Example Way, Milwaukee, WI 53202',steps:'Check in at gate 2',deliveryInstructions:'Receiver email: contact@example.test'}))
    form.set(key,value);
  return form;
}
const dispatch=form=>dispatchDraft(form,[driver],'owner',[{kind:'delivery',key:'extra4'}]).fields.steps;

test('import opts in only named stops, never emails from notes, removed stops or the broker',()=>{
  const form=assignment();
  form.set('extra3ArrivalNotifyEmail','removed@example.test');
  assert.ok(dispatch(form).every(s=>!Object.hasOwn(s,'arrivalNotifyEmail')));
  form.set('pickupArrivalNotifyEmail','  Shipping+3@Example.test ');
  form.set('extra4ArrivalNotifyEmail','dock@example.test');
  const steps=dispatch(form);
  assert.deepEqual(steps.map(s=>s.arrivalNotifyEmail),['shipping+3@example.test','dock@example.test',undefined,undefined,undefined]);
  assert.equal(steps.at(-1).brokerEmail,'broker@example.test');
  form.set('extra4ArrivalNotifyEmail','bad-address');
  assert.throws(()=>dispatch(form),/arrival email for Delivery 1/);
});

test('only one valid address may be requested per stop',()=>{
  for(const email of ['a@b','a@-d.test','a@d-.test','a@b..test','.a@b.test','a.@b.test','a..b@b.test',
    'a@b.test,b@c.test','a@b.test?cc=b@c.test','a@b.test\nbcc:b@c.test','a'.repeat(65)+'@d.test',
    'x@'+'t'.repeat(64)+'.test','x@'+'a.'.repeat(125)+'test']){
    assert.throws(()=>arrivalContact(email,'Pickup 1'),/arrival email for Pickup 1/);
  }
  assert.equal(arrivalContact('  ','Pickup 1'),'');
  assert.equal(arrivalContact('a@b-c.test','Pickup 1'),'a@b-c.test');
});

test('editing one requested contact leaves the broker, other stops and original instructions intact',()=>{
  const form=assignment();
  form.set('deliveryArrivalNotifyEmail','last@example.test');
  const load={steps:dispatch(form)};
  const route=load.steps.slice(0,3).map((s,i)=>({...s,key:'key'+i,number:i||1,note:s.detail}));
  const draft=companyLoadDraft(load,route);
  assert.equal(draft.stops[2].arrivalNotifyEmail,'last@example.test');
  assert.deepEqual(dispatchChanges(load,route,draft),{});
  draft.stops[1].arrivalNotifyEmail=' DOCK@EXAMPLE.TEST ';
  assert.deepEqual(dispatchChanges(load,route,draft),{steps:load.steps.map((s,i)=>i===1?{...s,arrivalNotifyEmail:'dock@example.test'}:s)});
  draft.stops[1].arrivalNotifyEmail='';
  draft.stops[2].arrivalNotifyEmail='';
  assert.deepEqual(dispatchChanges(load,route,draft),{steps:dispatch(assignment())});
  draft.stops[2].arrivalNotifyEmail='bad';
  assert.throws(()=>dispatchChanges(load,route,draft),/arrival email for Delivery 2/);
});

test('legacy single-stop review and editing use explicit route steps only when requested',()=>{
  const form=assignment();
  const load={steps:reviewedDriverSteps(form)};
  assert.ok(load.steps.every(s=>!s.kind&&!s.arrivalNotifyEmail));
  const route=['pickup','delivery'].map(kind=>({kind,number:1,address:form.get(kind)}));
  const draft=companyLoadDraft(load,route);
  draft.stops[1].arrivalNotifyEmail='gate@example.test';
  const {steps}=dispatchChanges(load,route,draft);
  const contact={kind:'delivery',title:'Delivery 1',address:form.get('delivery'),detail:form.get('delivery'),arrivalNotifyEmail:'gate@example.test'};
  assert.deepEqual(steps,[...load.steps,contact]);
  form.set('deliveryArrivalNotifyEmail','gate@example.test');
  assert.deepEqual(reviewedDriverSteps(form).filter(s=>s.kind),[contact]);
});

test('optional contacts are grouped by route order with no resend control for past stops',async()=>{
  const {register}=await import('node:module');
  register(new URL('../test-jsx-loader.mjs',import.meta.url));
  const {default:React}=await import('react');
  const {renderToStaticMarkup}=await import('react-dom/server');
  const {ArrivalContactGroup}=await import('../../app/operator/ArrivalContactField.jsx');
  const stops=[
    {key:'pickup',kind:'pickup',place:'Warehouse'},
    {key:'extra4',kind:'delivery',place:'First dock',arrivedAt:'2026-12-07T12:00:00Z'},
    {key:'delivery',kind:'delivery',address:'3 Example Road',arrivalNotifyEmail:'last@example.test'},
  ];
  const html=renderToStaticMarkup(React.createElement(ArrivalContactGroup,{stops,onChange:()=>{}}));
  assert.match(html,/^<details><summary>Shipper &amp; receiver arrival emails \(optional\)/);
  assert.match(html,/Stop 1 · Shipper · Warehouse/);
  assert.match(html,/Stop 2 · Receiver · First dock · Arrival already reported/);
  assert.doesNotMatch(html,/extra4ArrivalNotifyEmail|\brequired\b/);
  assert.match(html,/Stop 3 · Receiver · 3 Example Road/);
  assert.match(html,/name="deliveryArrivalNotifyEmail"[^>]*value="last@example.test"/);
  assert.match(html,/name="pickupArrivalNotifyEmail"[^>]*value=""/);
});
