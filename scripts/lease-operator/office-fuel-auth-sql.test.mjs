import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('fuel reader requires explicit ownership, pinned credentials, and an active lease', async () => {
  const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
  const db = new PGlite();
  const owner = randomUUID(), grant = randomUUID(), lease = randomUUID();
  const value = async (expression, args = []) => (await db.query('select '+expression+' as result',args)).rows[0].result;
  try {
    await db.exec(`
      create schema auth;create schema rr_lease_private;create schema vault;
      create role anon;create role authenticated;create role service_role;
      create table auth.users(id uuid primary key, email text,email_confirmed_at timestamptz);
      create table rr_lease_private.carrier_intake_mailboxes(carrier_user_id uuid,email text);
      create table rr_lease_private.operator_mail_sender(singleton boolean,sender_email text,
        subject_id text,grant_id uuid,revision uuid,invoice_drafts_consent boolean);
      create table vault.decrypted_secrets(id uuid,decrypted_secret text);
    `);
    const migration = await readFile(new URL('../../supabase/migrations/20261211021200_office_fuel_authorization.sql',import.meta.url),'utf8');
    await db.exec(migration);
    await db.exec('create table rr_lease_private.office_fuel_sync(singleton boolean,lease_id uuid,lease_until timestamptz)');
    const sender='nartaexpress@hotmail.com';
    await db.query('insert into auth.users values($1,$2,now())',[owner,sender]);
    await db.query('insert into rr_lease_private.carrier_intake_mailboxes values($1,$2)',[owner,sender]);
    await db.query("insert into rr_lease_private.operator_mail_sender values(true,$1,'pinned',$2,$3,true)",[sender,grant,randomUUID()]);
    await db.query("insert into rr_lease_private.office_fuel_sync values(true,$1,now()+interval '5 minutes')",[lease]);
    await db.query("insert into vault.decrypted_secrets values($1,'test-refresh')",[grant]);
    const readGrant = () => value('public.rr_office_fuel_read_grant($1)',[lease]);
    assert.equal(await readGrant(),null);
    assert.equal(await value('rr_lease_private.enable_office_fuel_import($1)',[randomUUID()]),false);
    assert.equal(await value('rr_lease_private.enable_office_fuel_import($1)',[owner]),true);
    assert.equal(await value('rr_lease_private.office_fuel_carrier()'),owner);
    assert.equal(await value('public.rr_office_fuel_read_grant($1)',[randomUUID()]),null);
    await db.exec('set role authenticated');
    await assert.rejects(readGrant(), /permission denied/);
    await db.exec('reset role;set role service_role');
    assert.equal((await readGrant()).refresh,'test-refresh');
    await assert.rejects(value('rr_lease_private.enable_office_fuel_import($1)',[owner]),/permission denied/);
    await db.exec('reset role');
    await db.exec("update rr_lease_private.operator_mail_sender set subject_id='changed'");
    assert.equal(await readGrant(),null);
    assert.equal(await value('rr_lease_private.enable_office_fuel_import($1)',[owner]),false);
    await db.exec("update rr_lease_private.operator_mail_sender set subject_id='pinned';update rr_lease_private.office_fuel_sync set lease_until=now()-interval '1 second'");
    assert.equal(await readGrant(),null);
    await db.exec('delete from rr_lease_private.office_fuel_mail_authorizations');
    assert.equal(await value('rr_lease_private.office_fuel_carrier()'),null);
  } finally {
    await db.close();
  }
});
