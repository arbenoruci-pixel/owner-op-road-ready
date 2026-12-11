import assert from 'node:assert/strict';
import test from 'node:test';
import {officeFuelAccessToken} from '../../supabase/functions/_shared/office-fuel-outlook.js';

const sender = 'nartaexpress@hotmail.com';
const grant = {sender, subject: 'test-office-account', revision: 'first', refresh: 'mock-refresh'};
function setup({bindings = [grant], token = {}, identity = {}, saved = true} = {}) {
  let reads = 0;
  const calls = [];
  const requests = [];
  const call = async (name, args) => {
    calls.push(name);
    if (name === 'rr_office_fuel_read_grant') {
      assert.equal(args.p_lease_id, 'test-lease');
      return bindings[Math.min(reads++, bindings.length - 1)];
    }
    assert.equal(name, 'rr_operator_mail_save');
    assert.equal(args.p_subject, grant.subject);
    assert.equal(args.p_revision, grant.revision);
    assert.equal(args.p_refresh, 'rotated');
    return saved;
  };
  const deps = {
    getEnv: name => name === 'RR_OPERATOR_MAIL_CLIENT_SECRET' ? 'fixture' : undefined,
    request: async (url, options) => {
      requests.push(url);
      if (url === 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token') {
        assert.equal(options.method, 'POST');
        assert.doesNotMatch(options.body.get('scope'), /mail\.send/i);
        return Response.json({access_token: 'fixture-access', scope: 'User.Read Mail.ReadWrite', ...token});
      }
      assert.equal(url, 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName');
      assert.equal(options.method ?? 'GET', 'GET');
      return Response.json({id: grant.subject, mail: sender, ...identity});
    },
  };
  return {run: () => officeFuelAccessToken(call, deps, 'test-lease'), calls, requests};
}

test('verified lease obtains access from the office identity', async () => {
  const fixture = setup();
  assert.equal(await fixture.run(), 'fixture-access');
  assert.equal(fixture.requests.length, 2);
});

test('missing opt-in or different mailbox stops before contacting Microsoft', async () => {
  for (const bound of [null, {...grant, sender: 'different@example.net'}]) {
    const fixture = setup({bindings: [bound]});
    await assert.rejects(fixture.run(), /fuel_connection/);
    assert.equal(fixture.requests.length, 0);
  }
});

test('wrong Microsoft subject or mailbox and absent read permission are rejected', async () => {
  for (const options of [
    {identity: {id: 'another-account'}}, {identity: {mail: 'another@example.net'}},
    {token: {scope: 'Mail.Send User.Read'}},
  ]) {
    const fixture = setup(options);
    await assert.rejects(fixture.run(), /fuel_connection/);
    assert.equal(fixture.calls.includes('rr_operator_mail_save'), false);
  }
});

test('rotating the grant tolerates a concurrent refresh only for the same authorized account', async () => {
  const token = {refresh_token: 'rotated'};
  const rotated = setup({token});
  assert.equal(await rotated.run(), 'fixture-access');
  assert.equal(rotated.calls.at(-1), 'rr_operator_mail_save');
  const raced = setup({token, saved: false, bindings: [grant, {...grant, revision: 'updated'}]});
  assert.equal(await raced.run(), 'fixture-access');
  for (const replacement of [null, grant, {...grant, revision: 'updated', subject: 'other'}]) {
    await assert.rejects(setup({token, saved: false, bindings: [grant, replacement]}).run(), /fuel_connection/);
  }
});
