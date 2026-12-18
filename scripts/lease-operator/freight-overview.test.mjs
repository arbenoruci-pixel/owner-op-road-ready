import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

register(new URL('../test-jsx-loader.mjs',import.meta.url));
register(new URL('./step3.css-loader.mjs',import.meta.url));
globalThis.React=React;
const {default:LoadCard}=await import('../../app/operator/TrainingLoadCard.jsx');
const route=[
  {key:'p1',kind:'pickup',number:1,place:'Warehouse',address:'100 River Rd, Elizabeth, NJ 07202',reference:'748521'},
  {key:'d1',kind:'delivery',number:1,place:'Store',address:'100 State St, Cheshire, CT 06410',schedule:'FCFS 8 AM – noon'},
  {key:'d2',kind:'delivery',number:2,place:'Depot',address:'100 Dock Rd, Rocky Hill, CT 06067'},
].map(stop=>({...stop,pods:[],arrivedAt:null}));
const load={id:'test-load',operator_id:'fixture',load_type:'FREIGHT',status:'assigned',gross_cents:260000,steps:[],
  broker_rules:{tripMileage:{loaded:180,empty:20,stops:route.map(stop=>stop.address)}}};
function view(options={}) {
  return renderToStaticMarkup(React.createElement(LoadCard,{
    route,load,initialOpen:true,gross:'$2,600.00',status:'Assigned',displayMode:'current',
    stopControls:stop=>React.createElement('button',{'data-control':stop.key},'Action'),
    ...options,
  }));
}

test('the open trip shows gross, dispatch miles, stop order and individual controls',()=>{
  const html=view();
  const hero=html.split('aria-label="Trip estimate"')[1].split('</section>')[0];
  assert.match(hero,/\$2,600/);
  assert.match(hero,/Empty.*20 .*Loaded.*180 .*Total.*200 .*Gross \/ mi.*\$13\.00/s);
  assert.match(hero,/Miles · Open mileage calculator/);
  const plan=html.split('aria-label="Remaining stops"')[1].split('</section>')[0];
  assert.match(plan,/2 deliveries.*Cheshire, CT.*FCFS 8 AM – noon.*Rocky Hill, CT/s);
  assert.match(html,/Copy pickup address/);
  assert.match(html,/Copy pickup number/);
  for(const s of route)assert.equal(html.split('data-control="'+s.key+'"').length-1,1);
  assert.doesNotMatch(html.split('aria-label="Route stops"')[1].split('</ol>')[0],/maps\/dir|geolocation/);
});
test('an unknown origin leaves total blank and uses only the loaded-mile basis',()=>{
  const html=view({load:{...load,broker_rules:{tripMileage:{...load.broker_rules.tripMileage,empty:null}}}});
  assert.match(html,/Empty.*—.*Loaded.*180 .*Total.*—.*Gross \/ loaded mi.*\$14\.44/is);
});
test('queued freight has a preview while cancelled and folded trips have no active calculator',()=>{
  assert.match(view({displayMode:'featured-next'}),/Remaining stops/);
  assert.doesNotMatch(view({initialOpen:false}),/Trip estimate/);
  assert.doesNotMatch(view({load:{...load,status:'cancelled'}}),/Trip estimate/);
  assert.doesNotMatch(view({load:{...load,load_type:'TONU'}}),/Trip estimate/);
});
test('a reported arrival retains its workflow and leaves pre-arrival preview',()=>{
  const html=view({route:route.map((s,i)=>i?s:{...s,arrivedAt:'2026-10-12T17:00:00Z'})});
  assert.doesNotMatch(html,/Remaining stops/);
  assert.match(html,/Stop 1 of 3 · Arrived.*data-control="p1".*Stop details/s);
});
