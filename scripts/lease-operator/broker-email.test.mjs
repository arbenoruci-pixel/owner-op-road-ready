import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

register(new URL('../test-jsx-loader.mjs', import.meta.url));
register(new URL('./step3.css-loader.mjs', import.meta.url));
globalThis.React = React;
const {default:BrokerEmail,brokerMessageHref} = await import('../../app/operator/BrokerEmail.jsx');
const {default:LoadCard} = await import('../../app/operator/TrainingLoadCard.jsx');
const load = {id:'fixture',status:'staging',load_number:'000-217',load_type:'FREIGHT',
  broker_name:'Example Brokerage',broker_rules:{brokerEmail:'assigned@example.test'},
  steps:[{title:'Check-in instructions',detail:'Dispatch parking notice.'}]};
const stop = {key:'p1',kind:'pickup',number:1,place:'Test Warehouse',reference:'PU-119',address:'200 Example Rd, Union, NJ 07083',note:'Possible site. Confirm the gate and the appointment before arrival.'};

test('driver can draft a neutral message before arrival to the actual assigned broker', () => {
  const markup = renderToStaticMarkup(React.createElement(BrokerEmail,{load,stop,label:'Pickup'}));
  assert.match(markup,/> Email broker</);
  assert.match(markup,/mailto:assigned@example.test\?/);
  const draft = new URL(brokerMessageHref('driver+broker@example.test',load,stop,'Pickup'));
  assert.equal(decodeURIComponent(draft.pathname),'driver+broker@example.test');
  assert.match(draft.searchParams.get('subject'),/000-217.*Pickup.*Test Warehouse/);
  assert.match(draft.searchParams.get('body'),/pickup at Test Warehouse for load #000-217/);
  assert.doesNotMatch(draft.searchParams.get('body'),/arrived|delivered|loaded|departed|checked in/i);
  assert.equal(brokerMessageHref('one@example.test,other@example.test',load,stop,'Pickup'),'');
  assert.equal(brokerMessageHref('one@example.test\r\nBcc:other@example.test',load,stop,'Pickup'),'');
  assert.equal(brokerMessageHref('',load,stop,'Pickup'),'');
});

test('unassigned email exposes a confirmed contact field without choosing another recipient', () => {
  const markup = renderToStaticMarkup(React.createElement(BrokerEmail,{load:{...load,broker_rules:{}},stop,label:'Pickup'}));
  assert.match(markup,/Confirmed broker email/);
  assert.doesNotMatch(markup,/mailto:/);
});

test('staged route places controls before the collapsed full stop instructions', () => {
  const markup = renderToStaticMarkup(React.createElement(LoadCard,{load,route:[stop],initialOpen:true,
    status:'Staging',stopControls:()=>React.createElement(BrokerEmail,{load,stop,label:'Pickup'})},
    React.createElement('p',null,load.steps[0].detail)));
  assert.ok(markup.indexOf('Email broker') < markup.indexOf(stop.note));
  assert.match(markup,/<details(?:\s+class="[^"]*")?><summary>Pickup instructions<\/summary><p>Possible site\. Confirm the gate/);
  assert.ok(markup.indexOf('Load Details') < markup.indexOf('Dispatch parking notice.'));
});
