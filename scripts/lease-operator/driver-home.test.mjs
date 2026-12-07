import {test} from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

register(new URL('../test-jsx-loader.mjs', import.meta.url));
register(new URL('./step3.css-loader.mjs', import.meta.url));
globalThis.React = React;
const {PortalSession} = await import('../../app/operator/PortalSession.jsx');
const {default:Workspace} = await import('../../app/operator/Step3Workspace.jsx');
const {default:LoadCard, trainingCardLoadId} = await import('../../app/operator/TrainingLoadCard.jsx');

const operator = {
  id:'operator', company_name:'Test workspace', driver_name:'Test driver', workspace_kind:'leased',
  carrier_user_id:'office', driver_user_id:'driver',
};

function workspace(user, selected = operator, workspacePicker, operators = [selected]) {
  return renderToStaticMarkup(React.createElement(PortalSession.Provider, {value:{}},
    React.createElement(Workspace, {operator:selected, operators, workspacePicker, session:{user:{id:user, email:user+'@example.test'}}})));
}

// The Training Demo icon is in Profile, outside the four driver tabs.
function checkDriverNavigation(html) {
  const tabs=html.match(/<nav[^>]*aria-label="Operator tabs"[^>]*>(.*?)<\/nav>/s)?.[1];
  assert.ok(tabs);
  assert.equal((tabs.match(/<button\b/g)||[]).length,4);
  assert.equal((tabs.match(/<svg[^>]*aria-hidden="true"/g)||[]).length,4);
  assert.match(html,/<button[^>]*aria-label="Training Demo"[^>]*><svg aria-hidden="true"/);
}

test('driver settings share one profile', () => {
  const driver = workspace('driver');
  const profile = driver.match(/<details[^>]*><summary[^>]*>Profile<\/summary>(.*?)<\/details>/s)?.[1];
  assert.ok(profile);
  for (const action of ['Refresh', 'Enable load alerts', 'Light mode', 'Sign out']) assert.ok(profile.includes(action));
  checkDriverNavigation(driver);
});

test('owner opens their own loads in the driver layout with dispatch in Profile', () => {
  const own = {...operator, workspace_kind:'carrier', driver_user_id:null};
  const picker = React.createElement('select', {'aria-label':'Workspace'});
  const html = workspace('office', own, picker);
  const profile = html.match(/<summary[^>]*>Profile<\/summary>(.*?)<\/details>/s)?.[1];
  assert.ok(profile);
  assert.match(profile, /aria-label="Workspace"/);
  assert.match(profile, />Company control</);
  assert.equal((html.match(/aria-label="Workspace"/g) || []).length, 1);
  assert.match(html, /data-driver-portal="true"/);
  checkDriverNavigation(html);
  assert.equal((html.match(/Write a driver notice/g) || []).length, 1);
  assert.doesNotMatch(html, /Enable load alerts/);
});

test('selecting a leased driver keeps their mobile layout and the owner account controls', () => {
  const own = {...operator, id:'office-workspace', workspace_kind:'carrier', driver_user_id:null};
  const picker = React.createElement('select', {'aria-label':'Workspace'});
  const preview = workspace('office', operator, picker, [own,operator]);
  assert.match(preview, /data-driver-portal="true"/);
  const profile = preview.match(/<summary[^>]*>Profile<\/summary>(.*?)<\/details>/s)?.[1];
  assert.ok(profile);
  assert.match(profile, /Test driver/);
  assert.match(profile, /aria-label="Workspace"/);
  assert.match(profile, />Company control</);
  assert.doesNotMatch(preview, /Enable load alerts|Enable detention alerts|Write a driver notice|Set my password/);
  for (const label of ['LOAD','PAY','DOCS','TRUCK']) assert.ok(preview.includes('>'+label+'<'));
});

test('signed-in drivers can open the inbox and only dispatch gets the publishing form', async () => {
  const driver = workspace('driver');
  assert.match(driver, /Driver notices/);
  assert.doesNotMatch(driver, /Publish to fleet drivers/);
  const {default: CarrierControl} = await import('../../app/operator/Step3Carrier.jsx');
  const own = {...operator, id:'office-workspace', workspace_kind:'carrier', driver_user_id:null};
  const office = renderToStaticMarkup(React.createElement(PortalSession.Provider, {value:{}},
    React.createElement(CarrierControl, {operators:[own,operator], openNotice:{operatorId:own.id}, done(){}})));
  assert.match(office, /Publish to fleet drivers/);
  assert.equal((office.match(/Write a driver notice/g) || []).length, 1);
});

test('load card puts actual stops and assigned POD controls ahead of broker copy and gross', () => {
  function card(id) {
    const load = {
      id, status:'assigned', load_number:'RC-167', broker_name:'Carrier fixture',
      pickup_address:'20 Main St, Dallas, TX 75201', delivery_address:'42 West St, Austin, TX 78701',
      steps:[],
    };
    return renderToStaticMarkup(React.createElement(LoadCard, {
      load, status:'Accepted', podStatus:'POD received', gross:'$1,000.00', initialOpen:true,
      controls:React.createElement('button', null, 'Upload POD'),
    }, React.createElement('p', null, 'Broker email preview')));
  }
  const real = card('separate-live-load');
  assert.match(real,/Dallas, TX → Austin, TX/);
  assert.match(real.split('</summary>')[0], /Accepted.*POD received/s);
  const order = ['Route stops','Upload POD','Load Details','$1,000.00','Broker email preview'];
  const positions=order.map(text=>real.indexOf(text));
  assert.ok(positions.every((pos,i)=>pos>=0 && (i===0 || pos>positions[i-1])));
  assert.doesNotMatch(real,/Rockford Foam|Tallmadge Plant|Lot 2/);
  assert.match(card(trainingCardLoadId),/Rockford Foam/);
});

test('an arrived stop leads the route while preserving its number, key and controls', () => {
  const load = {id:'fixture',load_number:'RC-168',status:'assigned',load_type:'FREIGHT',steps:[]};
  const stops = [
    {key:'p-1',kind:'pickup',number:1,place:'First shipper',arrivedAt:'2026-12-02T10:00:00Z'},
    {key:'d-1',kind:'delivery',number:1,place:'First receiver'},
    {key:'d-2',kind:'delivery',number:2,place:'Second receiver',arrivedAt:'2026-12-02T12:00:00Z'},
  ];
  const html = renderToStaticMarkup(React.createElement(LoadCard, {
    load,route:stops,arrivalActive:true,initialOpen:true,status:'Assigned',
    stopControls:(stop,label) => React.createElement('button',{'data-stop-key':stop.key},label+' action'),
  }));
  const stopsHtml = html.split('aria-label="Route stops"')[1].split('</ol>')[0];
  const items = [...stopsHtml.matchAll(/<li\b[^>]*>(.*?)<\/li>/gs)].map(match => match[1]);
  assert.equal(items.length,3);
  assert.equal(items.filter(item => /<details[^>]*\bopen\b/.test(item)).length,1, 'Earlier arrivals stay folded while another stop is current.');
  assert.match(items[0],/<details[^>]*open[^>]*>.*Delivery 2.*Stop 3 of 3 · Arrived.*Second receiver/s);
  assert.match(items[0],/data-stop-key="d-2">Delivery 2 action/);
  assert.match(items[1],/Stop 1 of 3.*First shipper/s);
  assert.match(items[2],/Stop 2 of 3.*First receiver/s);
  for (const stop of stops) assert.equal(stopsHtml.split('data-stop-key="'+stop.key+'"').length-1,1);
});

test('completed freight folds to the route and completion mark, with document exceptions visible', () => {
  const load = {id:'fixture',load_number:'RC-168',broker_name:'Sample broker',status:'delivered',
    load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',steps:[]};
  const route = [
    {key:'p',kind:'pickup',number:1,place:'Shipper',address:'100 Fixture St, Mexico, MO 65265',arrivedAt:'2026-12-02T10:00:00Z',pods:[]},
    {key:'d',kind:'delivery',number:1,place:'Receiver',address:'200 Fixture St, Farmingdale, NY 11735',doneAt:'2026-12-02T12:00:00Z',pods:[]},
  ];
  function summary(override = {}) {
    const html = renderToStaticMarkup(React.createElement(LoadCard,
      {load,route,completed:true,initialOpen:true,status:'Delivered',...override}));
    assert.match(html,/^<details\b(?![^>]*\bopen\b)[^>]*data-compact/);
    return html.slice(0,html.indexOf('</summary>'));
  }
  const done = summary();
  assert.match(done,/Mexico, MO → Farmingdale, NY/);
  assert.match(done,/<svg\b/);
  assert.match(done,/Completed/);
  assert.match(done,/#RC-168/);
  assert.doesNotMatch(done,/Sample broker|Next:|Arrived|Complete pickup/);
  const completionIssues = ['Pickup completion missing','POD missing'];
  const needsPaperwork = summary({completionIssues});
  assert.match(needsPaperwork,/Mexico, MO → Farmingdale, NY/);
  assert.match(needsPaperwork,/Completed/);
  for (const issue of completionIssues) assert.ok(needsPaperwork.includes(issue));
  assert.doesNotMatch(needsPaperwork,/POD correction|Cancelled/);
  const correction = summary({route:[route[0],{...route[1],pods:[{id:'pod',rejected:true}]}]});
  assert.match(correction,/POD correction/);
  assert.match(correction,/Completed/);
  assert.doesNotMatch(correction,/Cancelled/);
  const cancelled = summary({load:{...load,load_type:'TONU'},completionIssues});
  assert.match(cancelled,/Cancelled/);
  assert.doesNotMatch(cancelled,/Completed|Pickup completion missing|POD missing/);
});

test('the itinerary gives active work priority and keeps only actual assignments under Up next', async () => {
  const {driverItinerary,stopActivity} = await import('../../app/operator/driverItinerary.js');
  const now=Date.parse('2026-12-04T23:30:00Z');
  const load=(id,date,status='assigned')=>({id,status,pickup_at:date,pickup_timezone:'America/Chicago',updated_at:'r1'});
  const current=load('on-site','2026-12-04T18:00:00Z');
  const earlier=load('early','2026-12-04T13:00:00Z');
  const next=load('next','2026-12-05T15:00:00Z');
  const planned=load('planned','2026-12-03T14:00:00Z','staging');
  const activity=stopActivity([{arrivedAt:'2026-12-04T17:55:00Z'},{arrivedAt:null}]);
  const reports={[current.id]:{revision:'r1',finished:false,activity}};
  const all=[planned,next,earlier,current];
  assert.deepEqual(driverItinerary(all,reports,{now}),{current,upcoming:[earlier,next],planned:[planned]});
  reports[current.id].finished=true;
  assert.deepEqual(driverItinerary(all,reports,{now,showNext:true}),{current:null,upcoming:[earlier,next],planned:[planned]});
  assert.equal(driverItinerary([next],{},{now}).current,null,'Future pickup waits in Up next in the local appointment zone.');
  assert.equal(driverItinerary([current],{[current.id]:{revision:'old',finished:true}},{now}).current,current,'Updated assignments ignore stale route summaries.');
  assert.deepEqual(driverItinerary([planned,load('closed',null,'delivered')],{},{now}),{current:null,upcoming:[],planned:[planned]});
});
