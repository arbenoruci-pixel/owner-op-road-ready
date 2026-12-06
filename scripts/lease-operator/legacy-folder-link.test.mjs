import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {legacyFolderHref, readLegacyPage} from '../../app/operator/legacyFolderLink.js';

const key = id => JSON.stringify(['business', 'loads', id]);

test('folder fragments match only the account, saved key and normalized load reference', async () => {
  const digest = createHash('sha256').update(JSON.stringify(['a', key('local'), 'L-12'])).digest('hex');
  const link = await legacyFolderHref('a', key('local'), ' l-12 ');
  assert.equal(link, '/#rr-folder=' + digest);
  assert.notEqual(link, await legacyFolderHref('b', key('local'), 'L-12'));
  assert.notEqual(link, await legacyFolderHref('a', key('different'), 'L-12'));
  assert.notEqual(link, await legacyFolderHref('a', key('local'), 'L-13'));
  for (const unstable of ['array:1', key('row-12'), key(''), '["business","documents","local"]', 'bad']) {
    assert.equal(await legacyFolderHref('a', unstable, 'L-12'), '/#rr-folder=all');
  }
});

function portal() {
  const records = Array.from({length: 13}, (_, i) => ({legacy_key:key('id-' + i), load_number:'L-' + i}));
  const fixture = {
    account:'owner', calls:[],
    auth:{async getSession() { return {data:{session:{user:{id:fixture.account}}}}; }},
    rpc(name, params) {
      assert.equal(name, 'rr_lease_owner_legacy_loads');
      assert.deepEqual(params, {p_operator_id:'op'});
      return {
        order() { return this; },
        range(start, end) {
          fixture.calls.push([start, end]);
          if (fixture.switchTo) fixture.account = fixture.switchTo;
          return {data:records.slice(start, end + 1), error:fixture.error};
        },
      };
    },
  };
  return fixture;
}

test('history uses a lookahead without repeating a page boundary or missing a folder', async () => {
  const client = portal();
  const first = await readLegacyPage(client, 'op', 'owner', 0);
  const second = await readLegacyPage(client, 'op', undefined, 1);
  assert.deepEqual(client.calls, [[0,12],[12,24]]);
  assert.equal(first.more, true);
  assert.equal(second.more, false);
  assert.equal(first.rows.length, 12);
  assert.equal(second.rows.length, 1);
  assert.equal(new Set([...first.rows,...second.rows].map(row=>row.href)).size, 13);
  assert.equal(second.rows[0].href, await legacyFolderHref('owner', key('id-12'), 'L-12'));
});

test('changed sessions and read failures cannot expose or silently hide earlier loads', async () => {
  const client = portal();
  await assert.rejects(readLegacyPage(client, 'op', 'other', 0), /Account changed/);
  assert.deepEqual(client.calls, []);
  client.switchTo = 'other';
  await assert.rejects(readLegacyPage(client, 'op', 'owner', 0), /Account changed/);
  client.error = {message:'network'};
  await assert.rejects(readLegacyPage(client, 'op', 'other', 0), /unavailable/);
});
