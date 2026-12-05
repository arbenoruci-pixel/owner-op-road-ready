import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { PGlite } = await import(
  process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE) : '@electric-sql/pglite'
);
const db = new PGlite();
const migrations = new URL('../../supabase/migrations/', import.meta.url);
// All owners, sessions, events, locations, and signed days in this file are synthetic.
const fixture = (i) => 'b8000000-0000-4000-8000-' + String(i).padStart(12, '0');
const [owner, device, session, other, otherDevice, otherSession, run, staleRun, newSession] = Array.from(
  { length: 9 },
  (_, i) => fixture(i + 1),
);
const driver = 'driver_primary',
  gen = 7,
  dayPrior = '2025-04-07',
  date = '2025-04-08',
  date2 = '2025-04-09',
  fp = 'rods-110.1.0-00000001',
  fp2 = 'rods-110.1.0-00000002';
const reason = 'Owner confirmed the preceding status and missing state from the adjacent GPS-backed event.';
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const v = async (sql, args = []) => (await q(sql, args))[0]?.v;
const asAdmin = () => db.exec('reset role');
const asUser = async (o = owner, s = session) => {
  await db.exec('reset role;set role authenticated');
  await q("select set_config('exact_test.owner',$1,false),set_config('exact_test.session',$2,false)", [o, s]);
};
const row = (day, id, status, startMin, endMin, city, state) => ({
  day,
  id,
  status,
  startMin,
  endMin,
  city,
  state,
});
const r = (event) => Object.fromEntries(['day', 'id', 'status', 'startMin', 'endMin'].map((k) => [k, event[k]]));
const previous = row(dayPrior, 'day-before-SYN', 'OFF', 120, 1440, 'Salem', 'OR');
const target = row(date, 'coverage_fix_synthetic_target', 'OFF', 0, 100, 'Salem', '');
const evidence = row(date, 'position-SYN', 'ON', 100, 180, 'Salem', 'OR');
evidence.source = 'gps';
evidence.gps = true;
evidence.locationSource = 'gps';
evidence.lat = 44.94;
evidence.lng = -123.04;
const left = row(date2, 'left-SYN', 'OFF', 0, 480, 'Salem', 'OR');
const right = row(date2, 'right-SYN', 'ON', 540, 700, 'Salem', 'OR');
const expectedState = {
  version: 2,
  driverId: driver,
  kind: 'missing_state',
  day: date,
  startMin: 0,
  endMin: 100,
  status: 'OFF',
  before: r(previous),
  after: r(evidence),
  targetId: target.id,
  city: 'Salem',
  state: 'OR',
  signatures: { [dayPrior]: fp, [date]: fp },
  reason,
};
const expectedGap = {
  version: 2,
  driverId: driver,
  kind: 'confirmed_gap',
  day: date2,
  startMin: 480,
  endMin: 540,
  status: 'OFF',
  before: r(left),
  after: r(right),
  targetId: null,
  city: '',
  state: '',
  signatures: { [date2]: fp2 },
  reason,
};
const insert = async (kind, day, data, recordKey, when = run, u = owner, d = device, who = driver) =>
  q(
    "insert into public.road_ready_records (user_id,device_id,driver_id,record_key,kind,day,origin,data,deleted,last_seen_run) values ($1,$2,$3,$4,$5,$6,'device',$7::jsonb,false,$8)",
    [u, d, who, recordKey, kind, day, JSON.stringify(data), when],
  );
const queue = (m = expectedGap, g = gen, d = device, u = owner) =>
  v('select road_ready_private.queue_exact_manual_duty_v1($1,$2,$3,$4::jsonb,$5) v', [
    u,
    d,
    g,
    JSON.stringify(m),
    reason,
  ]);
const pending = (d = device, g = gen) => v('select public.rr_pending_exact_manual_duty_v1($1,$2) v', [d, g]);
const ack = (id, status, receipt, d = device, g = gen) =>
  v('select public.rr_ack_exact_manual_duty_v1($1,$2,$3,$4,$5::jsonb) v', [
    d,
    g,
    id,
    status,
    JSON.stringify(receipt),
  ]);
const allRecords = () => q('select * from public.road_ready_records order by user_id,device_id,record_key');
let n = 0;
const fails = [];
async function test(label, fn) {
  try {
    await fn();
    n++;
  } catch (e) {
    fails.push([label, e.message]);
    console.error('FAILED', label, e.message);
  }
}
const denied = (fn) => assert.rejects(fn, (err) => ['42501', 'P0001', 'P0002'].includes(err.code));
const mark = (kind, day, id) => kind + '/' + driver + '/' + day + (id ? '/' + id : '');
const updateData = async (day, id, patch) =>
  q(
    "update public.road_ready_records set data=data||$1::jsonb where day=$2 and data->>'id'=$3 and user_id=$4 and device_id=$5 and kind='duty_events'",
    [JSON.stringify(patch), day, id, owner, device],
  );
try {
  await db.exec(`
  create role authenticated;create role anon;create role service_role;
  create schema auth;create schema road_ready_private;grant usage on schema road_ready_private to authenticated;
  create table auth.users(id uuid primary key);
  create table auth.sessions(id uuid primary key,user_id uuid);
  create function auth.uid() returns uuid language sql as $$select current_setting('exact_test.owner',true)::uuid$$;
  create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('exact_test.session',true))$$;
  create function public.owner_op_access_v1() returns jsonb language sql as $$select jsonb_build_object('approved',coalesce(nullif(current_setting('exact_test.approved',true),''),'true')::boolean)$$;
  create table road_ready_private.active_devices(user_id uuid primary key,device_id uuid,session_id uuid,generation bigint,receive_pending boolean);
  create table public.rr_lease_operators(carrier_user_id uuid,workspace_kind text);
  create table public.road_ready_records(user_id uuid,device_id uuid,record_key text,kind text,origin text,locator jsonb not null default '{}',data jsonb,driver_id text,day text,payload_hash text not null default 'synthetic',revision bigint not null default 1,deleted boolean,last_seen_run uuid,captured_at timestamptz default now(),updated_at timestamptz default now(),primary key(user_id,device_id,record_key));
  create table public.road_ready_record_devices(user_id uuid,device_id uuid,run_id uuid,status text,completed_at timestamptz,seen_at timestamptz,primary key(user_id,device_id));
 `);
  for (const file of [
    '20261206050000_confirmed_duty_repair_jobs.sql',
    '20261206060000_exact_manual_duty_jobs.sql',
  ])
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  for (const [o, d, s] of [
    [owner, device, session],
    [other, otherDevice, otherSession],
  ]) {
    await q('insert into auth.users values ($1)', [o]);
    await q('insert into auth.sessions values($1,$2)', [s, o]);
    await q('insert into road_ready_private.active_devices values ($1,$2,$3,$4,false)', [o, d, s, gen]);
    await q("insert into public.rr_lease_operators values ($1,'carrier')", [o]);
    await q("insert into public.road_ready_record_devices values($1,$2,$3,'current',now(),now())", [o, d, run]);
  }
  for (const [d, fingerprint, events] of [
    [dayPrior, fp, [previous]],
    [date, fp, [target, evidence]],
    [date2, fp2, [left, right]],
  ]) {
    const signature = {
      signed: true,
      certifiedFingerprint: fingerprint,
      certifiedContent: {
        day: d,
        homeTimezone: 'America/New_York',
        events: events.map(({ id, ...event }) => event),
      },
    };
    await insert(
      'logbook_days',
      d,
      { day: d, events: events.length, driverId: driver, signature, certifyStatus: 'signed' },
      mark('day', d),
    );
    await insert('signatures', d, signature, mark('signatures', d));
    for (const ev of events) await insert('duty_events', d, ev, mark('event', d, ev.id));
  }
  const old = await allRecords();
  await test('wrong lease generation rejected', () => denied(() => queue(expectedGap, gen + 1)));
  await test('wrong owner/device tuple rejected', () => denied(() => queue(expectedGap, gen, otherDevice)));
  await test('wrong driver rejected', () => denied(() => queue({ ...expectedGap, driverId: 'other-driver' })));
  await test('stale archived fingerprint rejected', () =>
    denied(() => queue({ ...expectedGap, signatures: { [date2]: fp } })));
  await test('unrequested status rejected', () => denied(() => queue({ ...expectedGap, status: 'D' })));
  await test('missing source before rejected', () =>
    denied(() => queue({ ...expectedGap, before: { ...expectedGap.before, id: 'unknown' } })));
  await test('changed adjacent transition rejected', () =>
    denied(() => queue({ ...expectedGap, after: { ...expectedGap.after, startMin: 550 } })));
  await test('candidate overlapping current work rejected', () =>
    denied(() => queue({ ...expectedGap, startMin: 470 })));
  await test('changed state on source rejected', () => denied(() => queue({ ...expectedState, state: 'TX' })));
  await test('changed city on target rejected', () => denied(() => queue({ ...expectedState, city: 'Aurora' })));
  await test('unknown target rejected', () => denied(() => queue({ ...expectedState, targetId: 'unknown' })));
  await test('replacing existing state rejected', async () => {
    await updateData(date, target.id, { state: 'WI' });
    try {
      await denied(() => queue(expectedState));
    } finally {
      await updateData(date, target.id, { state: '' });
    }
  });
  await test('stale current evidence rejected', async () => {
    const key = mark('event', date, evidence.id);
    await q('update public.road_ready_records set last_seen_run=$1 where record_key=$2', [staleRun, key]);
    try {
      await denied(() => queue(expectedState));
    } finally {
      await q('update public.road_ready_records set last_seen_run=$1 where record_key=$2', [run, key]);
    }
  });
  await test('outdated header with absent current events rejected', async () => {
    const key = mark('day', date);
    await q('update public.road_ready_records set last_seen_run=$1 where record_key=$2', [staleRun, key]);
    try {
      await denied(() => queue(expectedState));
    } finally {
      await q('update public.road_ready_records set last_seen_run=$1 where record_key=$2', [run, key]);
    }
  });
  await test('missing state cannot be assigned without both witnesses', () =>
    denied(() => queue({ ...expectedState, after: null })));
  await test('null fingerprint rejected for a signed date', () =>
    denied(() => queue({ ...expectedGap, signatures: { [date2]: null } })));
  await test('unrelated extra signature rejected', () =>
    denied(() => queue({ ...expectedGap, signatures: { ...expectedGap.signatures, [date]: fp } })));
  await test('historical open-ended tail rejected', () =>
    denied(() =>
      queue({
        ...expectedGap,
        startMin: right.endMin,
        endMin: 1440,
        before: r(right),
        after: null,
        status: right.status,
      }),
    ));
  await test('covered gap rejected', async () => {
    const inside = row(date2, 'inside-SYN', 'ON', 500, 501, 'Salem', 'OR'),
      id = mark('event', date2, inside.id);
    await insert('duty_events', date2, inside, id);
    try {
      await denied(() => queue(expectedGap));
    } finally {
      await q('delete from public.road_ready_records where record_key=$1', [id]);
    }
  });
  let stateId, gapId;
  await test('operator queues state correction', async () => {
    stateId = await queue(expectedState);
    assert.match(stateId, /^[a-f0-9-]{36}$/);
  });
  await test('operator queues gap correction', async () => {
    gapId = await queue(expectedGap);
    assert.match(gapId, /^[a-f0-9-]{36}$/);
  });
  if (!stateId || !gapId) throw Error('Baseline valid fixtures not accepted; dependent tests skipped');
  await test('operator queue is idempotent', async () => {
    assert.equal(await queue(expectedGap), gapId);
    assert.equal(await queue(expectedState), stateId);
  });
  await asUser();
  await test('operator-only queue', () => denied(() => queue(expectedGap)));
  await test('authenticated cannot access private job table', () =>
    denied(() => q('select manifest from road_ready_private.exact_manual_duty_jobs')));
  await test('authenticated cannot modify job table directly', () =>
    denied(() => q("update road_ready_private.exact_manual_duty_jobs set status='conflict' where false")));
  await test('original device receives exact immutable manifest', async () => {
    const entry = await pending();
    assert.deepEqual(entry.manifest, entry.id === stateId ? expectedState : expectedGap);
  });
  await test('incorrect current lease denied', () => denied(() => pending(device, gen + 1)));
  await test('incorrect device denied', () => denied(() => pending(otherDevice)));
  await asUser(other, otherSession);
  await test('other users queue is empty', async () => assert.equal(await pending(otherDevice), null));
  await test('other tenant cannot ACK', () =>
    denied(() => ack(gapId, 'conflict', { reason: 'Changed' }, otherDevice)));
  await asUser(owner, otherSession);
  await test('session not matched to owner is rejected', () => denied(() => pending()));
  await asUser();
  await asAdmin();
  await q('insert into auth.sessions values($1,$2)', [newSession, owner]);
  await q('update road_ready_private.active_devices set session_id=$1 where user_id=$2', [newSession, owner]);
  await asUser(owner, newSession);
  await test('new session cannot inherit old correction', async () => assert.equal(await pending(), null));
  await test('new session cannot ACK old item', () => denied(() => ack(gapId, 'conflict', { reason: 'Changed' })));
  await asAdmin();
  await q('update road_ready_private.active_devices set session_id=$1,receive_pending=true where user_id=$2', [
    session,
    owner,
  ]);
  await asUser();
  await test('receive-pending blocks device', () => denied(() => pending()));
  await test('receive-pending blocks ACK', () => denied(() => ack(gapId, 'conflict', { reason: 'Changed' })));
  await asAdmin();
  await q('update road_ready_private.active_devices set receive_pending=false where user_id=$1', [owner]);
  await asUser();
  await q("select set_config('exact_test.approved','false',false)");
  await test('disabled account blocked', () => denied(() => pending()));
  await q("select set_config('exact_test.approved','true',false)");
  for (const [label, receipt] of [
    ['wrong id', { candidateIds: [stateId], days: [date2] }],
    ['wrong day', { candidateIds: [gapId], days: [date] }],
    ['duplicate id', { candidateIds: [gapId, gapId], days: [date2] }],
    ['extra day', { candidateIds: [gapId], days: [date2, date] }],
  ])
    await test('invalid receipt ' + label, () =>
      denied(() => ack(gapId, 'applied', { committedAt: '2026-01-01T00:00:00.000Z', ...receipt })),
    );
  await test('empty conflict reason refused', () => denied(() => ack(gapId, 'conflict', { reason: ' ' })));
  await test('receipt cannot set another lifecycle phase', () => denied(() => ack(gapId, 'pending', {})));
  await test('applied receipt requires commit time', () =>
    denied(() => ack(gapId, 'applied', { candidateIds: [gapId], days: [date2] })));
  const done = { candidateIds: [gapId], days: [date2], committedAt: '2026-01-01T00:00:00.000Z' };
  await test('exact completed receipt accepted', async () =>
    assert.equal((await ack(gapId, 'applied', done)).status, 'applied'));
  await test('same ACK idempotent', async () =>
    assert.equal((await ack(gapId, 'applied', done)).status, 'applied'));
  await test('completed receipt immutable', () =>
    denied(() => ack(gapId, 'conflict', { reason: 'Changed after ACK' })));
  const conflict = { reason: 'Phone original differs from reviewed snapshot.' };
  await test('conflict accepted', async () =>
    assert.equal((await ack(stateId, 'conflict', conflict)).status, 'conflict'));
  await test('conflicted job repeat receipt idempotent', async () =>
    assert.equal((await ack(stateId, 'conflict', conflict)).status, 'conflict'));
  await test('nothing pending for this device', async () => assert.equal(await pending(), null));
  await asAdmin();
  await q('delete from auth.sessions where id=$1', [session]);
  await asUser();
  await test('revoked authentication session blocks reads', () => denied(() => pending()));
  await test('revoked authentication session blocks acknowledgements', () =>
    denied(() => ack(gapId, 'applied', done)));
  for (const role of ['anon', 'service_role']) {
    await db.exec('reset role;set role ' + role);
    await test(role + ' blocked from delivery', () => denied(() => pending()));
    await test(role + ' blocked from queue', () => denied(() => queue(expectedGap)));
  }
  await asAdmin();
  await test('all signed originals, active evidence and all metadata identical', async () =>
    assert.deepEqual(await allRecords(), old));
} finally {
  console.log(n + ' isolated database checks passed; ' + fails.length + ' failed.');
  await db.close();
  if (fails.length) process.exitCode = 1;
}
