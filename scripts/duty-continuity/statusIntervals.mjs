import assert from 'node:assert/strict';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';

const list = 'source/src/modules/logbook/EventList.jsx';
let source = readFileSync(list, 'utf8');
function patch(before, after) {
  assert.equal(source.split(before).length, 2, 'Unexpected event list anchor: ' + before);
  source = source.replace(before, () => after);
}

// Reuse the ON activity disclosure for other statuses. The graph, selection
// callbacks and editors still receive the original, individual records.
if (!source.includes("from './statusIntervals.js'")) {
  patch("import {onDutyIntervals} from './onDutyIntervalsV110380.js';",
        "import {statusIntervals} from './statusIntervals.js';");
  patch('onDutyIntervals(events).map', 'statusIntervals(events).map');
  patch('data-on-duty-interval={group.map(e=>e.id).join(\' \')} aria-label="Continuous On Duty"',
        `data-status-interval={first.status}
        data-on-duty-interval={first.status==='ON' ? group.map(e=>e.id).join(' ') : undefined}
        aria-label={first.status==='ON' ? 'Continuous On Duty' : 'Continuous '+label(first.status)}`);
  patch("color('ON')}}>ON</div>",'color(first.status)}}>{first.status}</div>');
  patch("label('ON')", 'label(first.status)');
  // Saving an Insert selects its source ID. Keep details collapsed on return
  // so this never looks like a second status. Select mode still opens all IDs.
  patch('<summary>Edit activities</summary>',
        "<summary>{first.status==='ON' ? 'Edit activities' : 'Edit entries'}</summary>");
}
copyFileSync(new URL('./statusIntervals.js', import.meta.url), 'source/src/modules/logbook/statusIntervals.js');
writeFileSync(list, source);
