import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {checkInInstants,checkInZone,detentionEmail,detentionStage,localCheckInValue} from '../../app/operator/detentionReminder.js';
register(new URL('../test-jsx-loader.mjs',import.meta.url));
register(new URL('./step3.css-loader.mjs',import.meta.url));
const {DetentionCard} = await import('../../app/operator/DetentionReminder.jsx');

const pickup = {key:'pick',kind:'pickup',place:'Warehouse',address:'100 Example Drive',zone:'America/New_York'};
const load = {id:'load',load_number:'007',broker_rules:{brokerEmail:'assigned@example.test',brokerPhone:'312-555-0156'}};
const state = {stopKey:pickup.key,checkInAt:'2026-12-02T15:17:00Z',notifyAt:'2026-12-02T16:47:00Z',remindAt:'2026-12-02T16:32:00Z',noticeMinutes:90,noticeSource:'broker',contactedAt:null};
const at = date => Date.parse('2026-12-02T' + date + 'Z');

test('reminder starts 15 minutes before the broker deadline, rounds partial minutes upward and stays stopped once contacted', () => {
  assert.deepEqual(detentionStage(state,at('16:31:59')),{kind:'waiting',minutes:16});
  assert.deepEqual(detentionStage(state,at('16:32:00')),{kind:'soon',minutes:15});
  assert.deepEqual(detentionStage(state,at('16:46:59')),{kind:'soon',minutes:1});
  assert.deepEqual(detentionStage(state,at('16:47:00')),{kind:'due'});
  assert.deepEqual(detentionStage({...state,contactedAt:state.notifyAt},at('19:03:00')),{kind:'contacted'});
});

test('email uses the assigned broker, actual local check-in and stop, and requests written approval and payable start time', () => {
  const email = detentionEmail(load,pickup,'Pickup',state.checkInAt);
  assert.equal(email.recipient,'assigned@example.test');
  const u = new URL(email.href);
  assert.equal(u.searchParams.get('subject'),'Detention request – load 007 – Pickup');
  assert.match(u.searchParams.get('body'),/Dec 2, 10:17 AM EST/);
  assert.match(u.searchParams.get('body'),/detention approval in writing, the payable start time and the hourly rate/);
  assert.equal(detentionEmail({...load,broker_rules:{}},pickup,'Pickup',state.checkInAt),null);
});

test('local check-in corrections use the stop time zone and expose missing or repeated times at DST boundaries', () => {
  assert.equal(localCheckInValue(state.checkInAt,pickup.zone),'2026-12-02T10:17');
  assert.deepEqual(checkInInstants('2026-12-02T10:17',pickup.zone),['2026-12-02T15:17:00.000Z']);
  assert.deepEqual(checkInInstants('2026-11-01T01:30',pickup.zone),['2026-11-01T05:30:00.000Z','2026-11-01T06:30:00.000Z']);
  assert.deepEqual(checkInInstants('2026-03-08T02:30',pickup.zone),[]);
  assert.deepEqual(checkInInstants('2026-02-30T02:30',pickup.zone),[]);
  assert.deepEqual(checkInInstants('unknown',pickup.zone),[]);
  assert.equal(checkInZone('Invalid/Zone'),'UTC');
  assert.equal(checkInZone(null),'UTC');
});

test('driver can email, dial the assigned broker and explicitly mark notified; acknowledged stop hides all three actions', () => {
  const render = (s,t) => renderToStaticMarkup(React.createElement(DetentionCard,{state:s,load,stop:pickup,label:'Pickup',now:at(t),recordedAt:state.checkInAt}));
  const imminent = render(state,'16:35:00');
  assert.match(imminent,/12 min/);
  assert.match(imminent,/mailto:assigned@example.test/);
  assert.match(imminent,/tel:\+13125550156/);
  assert.match(imminent,/Mark broker notified/);
  assert.match(imminent,/Correct check-in time/);
  assert.match(imminent,/Broker notification rule/);
  const company = render({...state,noticeSource:'company'},'17:35:00');
  assert.match(company,/Company reminder/);
  assert.match(company,/Confirm the broker’s detention terms/);
  assert.match(company,/Notify the broker now/);
  const closed = render({...state,contactedAt:state.notifyAt},'17:35:00');
  assert.match(closed,/Broker notified/);
  assert.doesNotMatch(closed,/mailto:|tel:|Mark broker notified/);
});

test('early check-in keeps the driver’s actual time and shows the server appointment fallback only for company reminders', () => {
  const stop = {...pickup,at:'2026-12-02T17:00:00Z'};
  const render = (s,t) => renderToStaticMarkup(React.createElement(DetentionCard,{state:s,load,stop,label:'Pickup',now:at(t),recordedAt:state.checkInAt}));
  const fallback = {...state,noticeSource:'company',remindAt:'2026-12-02T18:15:00Z',notifyAt:'2026-12-02T18:30:00Z'};
  const waiting = render(fallback,'16:48:00');
  assert.match(waiting,/90 min after the appointment/);
  assert.match(waiting,/Dec 2, 10:17 AM EST/);
  assert.match(waiting,/Dec 2, 1:30 PM EST/);
  assert.doesNotMatch(waiting,/Notify the broker now|Broker detention notice due|earlier check-in/);
  assert.match(render(fallback,'18:15:00'),/If still waiting, notify the broker in 15 min/);
  assert.match(render(state,'16:48:00'),/90 min after check-in/);
  assert.match(render({...state,noticeSource:'company'},'16:30:00'),/90 min after check-in/);
});
