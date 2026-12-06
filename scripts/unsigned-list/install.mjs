import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const folder = 'source/src/modules/logbook/';
const screen = 'UnsignedLogsScreen.jsx';
const input = name => new URL(name, import.meta.url);
const before = readFileSync(folder + screen, 'utf8');
if (before !== readFileSync(input(screen), 'utf8')) {
  assert.equal(createHash('sha256').update(before).digest('hex'),
    '922f96061f2c38374a6e3ba9e282ee6e84e8c844b2fb3b52e5b8c655ce87281c', 'Review existing unsigned-list behavior before replacing it');
}
copyFileSync(input(screen), folder + screen);
for (const file of ['visibleReviews.js', 'unsignedDayTitle.js', 'unsignedReviewClient.js', 'unsignedReview.worker.js', 'unsignedReviewLogic.js']) {
  copyFileSync(input(file), folder + file);
}
const app = 'source/src/app/App.jsx';
let source = readFileSync(app, 'utf8');
if (source.includes('days={signableLogDays(state)}')) {
  for (const [oldText, newText] of [
    ['      days={signableLogDays(state)}\n', ''],
    ['import { signableLogDays, signConfirmMessage, signBlockMessage }', 'import { signConfirmMessage, signBlockMessage }'],
  ]) {
    assert.equal(source.split(oldText).length, 2);
    source = source.replace(oldText, newText);
  }
  writeFileSync(app, source);
}
assert.ok(source.includes('<UnsignedLogsScreen') && source.includes('onSignAll={signLogDays}'));
