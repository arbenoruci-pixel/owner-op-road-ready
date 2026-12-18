import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {brokerCallOptions} from '../../app/operator/stopGuide.js';
import {stopPresentation} from '../../app/operator/stopPresentation.js';

register(new URL('../test-jsx-loader.mjs',import.meta.url));
register(new URL('./step3.css-loader.mjs',import.meta.url));
const {default:BrokerCall} = await import('../../app/operator/BrokerCall.jsx');

const phone = '800-555-0123 x534';
const href = 'tel:+18005550123;ext=534';
const contact = 'Morgan Holden ' + phone;
const tracking = contact + '. Call on arrival and departure at each stop and daily by 10 AM ET.';
const trip = (options={},steps=[]) => ({
  broker_name:'Fixture Transport', broker_rules:{brokerEmail:'mholden@example.test',tracking,...options},steps
});
const pickup = {kind:'pickup',number:1,note:'Call ' + phone + ' on arrival/departure.'};
const assigned = load => brokerCallOptions(load,pickup).assigned;
const calls = (load,stop) => stopPresentation(load,stop).facilityCalls;

test('the tracking contact is a single accessible broker link at pickup and delivery',()=>{
  const load = trip();
  assert.deepEqual(assigned(load),{label:phone,href});
  for (const kind of ['pickup','delivery']) {
    const stop = {...pickup,kind};
    const facilityCalls = calls(load,stop);
    assert.deepEqual(facilityCalls,[]);
    const html = renderToStaticMarkup(React.createElement(BrokerCall,{load,stop,facilityCalls}));
    assert.match(html,/aria-label="Call broker"/);
    assert.ok(html.includes('href="'+href+'"'));
    assert.ok(html.includes('<small>'+phone+'</small>'));
    assert.doesNotMatch(html,/Call shipper|Call receiver|<summary/);
  }
});

test('require a matching assigned email or an explicit broker telephone label',()=>{
  assert.equal(assigned(trip({brokerEmail:'Morgan.Holden@example.test'})).href,href);
  assert.equal(assigned(trip({tracking:'Broker phone: (800) 555-0123 ext. 534',brokerEmail:null})).href,href);
  for (const brokerEmail of [null,'other@example.test','holden@example.test','mholden2@example.test','mholden']) {
    assert.equal(assigned(trip({brokerEmail})),undefined);
  }
  for (const value of [
    phone, 'Call '+phone+' on arrival.', 'Call the broker at '+phone+' if late.',
    'After-hours: '+contact, 'Receiver phone: '+phone, 'Shipper: '+contact,
    contact+' for detention.',contact+' after 5 PM.',contact+'. Call only if late.',
    contact+'. Call daily for breakdowns.',contact+'. Call on arrival and departure at the first pickup.',
    'Broker phone: '+phone+' for a rejection.',contact+'. Backup 312-555-0114.',
    contact+'. Broker phone: 800-555-0123 x123.',contact+' or the night shift.'
  ]) assert.equal(assigned(trip({tracking:value})),undefined,value);
});

test('structured contacts retain priority and conflicting or malformed ones never fall through',()=>{
  const load=trip({brokerPhone:'312-555-0114'});
  assert.equal(assigned(load).href,'tel:+13125550114');
  assert.deepEqual(calls(load,pickup),[]);
  assert.equal(assigned(trip({brokerPhone:'312-555-0114',broker_phone:'312-555-0115'})),undefined);
  assert.equal(assigned(trip({brokerPhone:'312-555-0114'},[{title:'Broker contact',brokerPhone:phone}])),undefined);
  assert.equal(assigned(trip({brokerPhone:'not a valid number'})),undefined);
});

test('a reused broker line is excluded while distinct facility numbers remain callable',()=>{
  const load = trip();
  const view = note=>calls(load,{...pickup,note}).map(item=>item.href);
  assert.deepEqual(view('Call 800-555-0123 when you arrive.'),[]);
  assert.deepEqual(view('Call (800) 555-0123 ext. 534 on arrival. Call shipper at 312-555-0120.'),['tel:+13125550120']);
  assert.deepEqual(view('Call shipper at 800-555-0123 x901.'),['tel:+18005550123;ext=901']);
  assert.deepEqual(calls(trip({tracking:null,brokerPhone:phone}),pickup),[]);
});
