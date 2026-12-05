import assert from 'node:assert/strict';
import {register} from 'node:module';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture} from '../recorded-coverage/fixture.mjs';

register(new URL('../test-jsx-loader.mjs', import.meta.url));
const {default: LogCheck} = await import('../../source/src/modules/logbook/LogCheckPanel.jsx');
const href = 'href="/logbook-recovery#confirmed-duty"';

function render(state) {
  const events = state.eventsByDay[state.activeDay];
  return renderToStaticMarkup(React.createElement(LogCheck, {events, state}));
}

test('primary driver can open corrections from collapsed Log Check without a network or data mutation', () => {
  // A signed day may open the book-wide recovery screen. Its original stays intact.
  const state = {...fixture(), view:'day', activeDriverId:'driver_primary'};
  const original = structuredClone(state);
  const html = render(state);
  assert.equal(html.split(href).length, 2);
  assert.match(html, /<\/button>\s*<a [^>]+lang="sq"[^>]*>Rregullo ndërprerjet<\/a>/);
  assert.ok(!html.includes('logcheck-cards'));
  assert.deepEqual(state, original);
  const legacy = {...fixture({signed:false}), view:'day'};
  assert.ok(render(legacy).includes(href));
});

test('co-driver, DOT preparation, moving, selection and open edit views have no corrections link', () => {
  const state = {...fixture(), view:'day', activeDriverId:'driver_primary'};
  for (const override of [
    {activeDriverId:'driver_two'}, {activeDriverId:undefined,teamDrivers:[{id:'driver_two'}]},
    {view:'dot'}, {dotPreparationReturn:true}, {currentStatus:'D'}, {selectMode:true}, {sheet:{type:'edit'}}
  ]) assert.ok(!render({...state,...override}).includes(href), JSON.stringify(override));
});
