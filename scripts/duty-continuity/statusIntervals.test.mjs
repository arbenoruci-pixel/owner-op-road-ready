import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {statusIntervals} from '../../source/src/modules/logbook/statusIntervals.js';
register(new URL('../test-jsx-loader.mjs',import.meta.url));
const {default:EventList} = await import('../../source/src/modules/logbook/EventList.jsx');
const row = (id, startMin, endMin, extra={}) => Object.freeze({
  id, status:'OFF', startMin, endMin, note:'Off Duty', city:'Chicago', state:'IL', ...extra,
});
const records = Object.freeze([row('before',0,833), row('after',833,1440)]);
const render = (events, props={}) => renderToStaticMarkup(React.createElement(EventList,{events,...props}));

test('the two 1:53 PM OFF entries display as one full day, preserving both edit targets',()=>{
  const snapshot = structuredClone(records);
  const html = render(records);
  assert.equal((html.match(/class="event-badge"/g)||[]).length,1);
  assert.match(html,/data-status-interval="OFF"/);
  assert.match(html,/>OFF DUTY<\/b><span>12:00:00 AM – 12:00:00 AM · 24h<\/span>/);
  assert.match(html,/<details class="on-duty-details-v110381"><summary>Edit entries<\/summary>/);
  assert.match(html,/data-log-event-id="before"/);
  assert.match(html,/data-log-event-id="after"/);
  assert.doesNotMatch(html.split('<details')[0],/1:53:00 PM/);
  for (const event of records) {
    const selected = render(records,{selectedId:event.id});
    assert.doesNotMatch(selected,/<details [^>]*open=/,'a saved selection must leave the summary collapsed');
    assert.match(selected,new RegExp('data-log-event-id="'+event.id+'" class="event-row clean-event-row selected'));
    assert.equal((selected.match(/Edit selected event/g)||[]).length,1);
  }
  const bulk = render(records,{selectMode:true});
  assert.match(bulk,/<details [^>]*open=/);
  assert.equal((bulk.match(/type="checkbox"/g)||[]).length,2);
  assert.deepEqual(records,snapshot);
});

test('continuous rows preserve the status, live endpoint, notes and ON activity controls',()=>{
  for (const status of ['SB','D','ON']) {
    const rows = [row('a',0,60,{status,note:'First note'}),row('b',60,75,{status,note:'Second note',isLive:true})];
    const html = render(rows).split('<details')[0];
    assert.match(html, new RegExp('data-status-interval="'+status+'"'));
    assert.match(html,/Now · 1h 15m/);
    assert.match(html,/First note · Second note/);
    assert.match(html,new RegExp('class="event-badge"[^>]*>'+status+'<'));
    if (status==='ON') assert.match(render(rows),/<summary>Edit activities<\/summary>/);
  }
  const carry = [row('carry',0,20,{displayOnly:true}),row('real',20,30)];
  assert.match(render(carry),/Edit continued status/);
});

test('no merging across a gap, overlap, invalid row, ID collision, status or context change',()=>{
  const before = row('a',0,833,{driverId:'driver',day:'2026-12-05'});
  for (const next of [
    row('b',834,1440),row('b',832,1440),row('b',833,833),row('b',833,1441),row('a',833,1440),
    row('b',833,1440,{status:'SB'}),row('b',833,1440,{driverId:'other'}),
    row('b',833,1440,{day:'2026-12-06'}),row('b',833,1440,{special_mode:'personal_conveyance'}),
  ]) assert.equal(statusIntervals([before,next]).length,2);
  assert.deepEqual(statusIntervals([]),[]);
  const three = [row('a',0,20),row('b',20,45),row('c',45,80)];
  assert.deepEqual(statusIntervals(three),[three]);
  assert.equal(statusIntervals(three)[0][2],three[2]);
});
