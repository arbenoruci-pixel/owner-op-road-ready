// Isolated PostgreSQL verification. No real token, mailbox, money movement, or network requests.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const ownerWorkspace='accd2c46-63e7-470d-a67b-a5c6f5108f2a';
const leasedWorkspace='0d4fe1a5-d3c7-4182-a54a-b9e9e75e156f';
const grant=randomUUID();
const read = name => readFile(new URL('../../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
const query = (sql, args = []) => db.query(sql, args);
const value = async (sql, args = []) => Object.values((await query('select ' + sql, args)).rows[0])[0];
const exec = sql => db.exec(sql);
const office = 'nartaexpress@hotmail.com';
const control = 'rr_lease_private.office_fuel_sync';
function fixture(id, driver, truck, content) {
  const bytes = Buffer.from('%PDF-1.7\n' + content + '\n%%EOF\n');
  const transaction = 'mudflap:t' + id;
  return {
    reference: transaction, issuedOn:'2025-11-01', driver, truck, amountCents:19785,
    title:'Mudflap fuel receipt ' + transaction, fileName:'receipt.pdf', mime:'application/pdf',
    sourceRef:'outlook:' + office + ':<fixture-' + id + '@mudflap.invalid>:attachment-1',
    messageId:'fixture-' + id, sha256:createHash('sha256').update(bytes).digest('hex'), data:bytes.toString('base64'),
  };
}
let job;
const record = receipt => value('public.rr_office_fuel_record($1,$2::jsonb)', [job.lease_id, JSON.stringify(receipt)]);
async function claim() {
  await exec('select rr_lease_private.wake_office_fuel()');
  const ticket = await value("body->>'ticket' from test.wakes order by id desc limit 1");
  const next = await value('public.rr_office_fuel_claim($1)', [ticket]);
  assert.ok(next?.lease_id, 'a one-time ticket claims an import');
  assert.equal(await value('public.rr_office_fuel_claim($1)', [ticket]), null, 'ticket cannot be replayed');
  return next;
}
const readyCount = () => value("count(*)::int from public.rr_lease_wallet_documents where category='fuel_receipt' and is_current and is_ready");
try {
  await exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage; create schema extensions; create schema net; create schema cron; create schema test;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit integer, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key,name text,bucket_id text,metadata jsonb);
    create function extensions.gen_random_bytes(integer) returns bytea language sql as $$ select decode(repeat('ab',$1),'hex') $$;
    create function extensions.digest(text,text) returns bytea language sql as $$ select sha256(convert_to($1,'UTF8')) $$;
    create table test.wakes(id serial primary key,url text,body jsonb);
    create function net.http_post(url text,body jsonb,timeout_milliseconds integer) returns bigint language sql as $$
      insert into test.wakes(url,body) values($1,$2) returning id::bigint $$;
    create table test.cron(name text primary key,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language plpgsql as $$
      begin insert into test.cron values($1,$2,$3); return 1; end $$;
  `);
  for (const name of ['20261126073000_leased_operator_workspace', '20261126120000_lease_operator_wallet',
    '20261126130000_lease_carrier_workspace', '20261126143000_lease_intake_review']) {
    await exec(await read(name));
  }
  await exec(`
    create schema vault;
    create table vault.decrypted_secrets(id uuid primary key,decrypted_secret text);
    create table rr_lease_private.carrier_intake_mailboxes(carrier_user_id uuid primary key,email text);
    create table rr_lease_private.operator_mail_sender(singleton boolean primary key,sender_email text,subject_id text,
      grant_id uuid,revision uuid,invoice_drafts_consent boolean);
    alter table public.rr_lease_operators add column company_archived_at timestamptz;
    alter table public.rr_lease_adjustments add column intake_status text not null default 'POSTED' check(intake_status in ('DRAFT','POSTED'));
    create table rr_lease_private.freight_week_deliveries(operator_id uuid,week_start date,revision integer,status text,primary key(operator_id,week_start,revision));
    create table rr_lease_private.freight_fuel_deferrals(receipt_id uuid primary key, operator_id uuid, purchased_on date, week_start date);
    create table public.rr_lease_freight_payments(operator_id uuid,week_start date,primary key(operator_id,week_start));
    create table public.rr_lease_settlement_snapshots(settlement_id uuid primary key,operator_id uuid);

  `);
  await query('insert into auth.users values($1,$2,now())', [owner, office]);
  await query('insert into rr_lease_private.carrier_intake_mailboxes values($1,$2)',[owner,office]);
  await query('insert into vault.decrypted_secrets values($1,$2)',[grant,'fixture-only']);
  await query("insert into rr_lease_private.operator_mail_sender values(true,$1,'fixture-subject',$2,$3,true)",[office,grant,randomUUID()]);
  await query(`insert into public.rr_lease_operators(id,carrier_user_id,company_name,driver_name,share_bps,workspace_kind)
    values($1,$3,'Narta Express LLC','Arben Oruci',10000,'carrier'),($2,$3,'Tolaj Trucking Corp','Shkumbin Hasangjekaj',9200,'leased')`,
    [ownerWorkspace,leasedWorkspace,owner]);
  await exec(await read('20261211021200_office_fuel_authorization'));
  await exec(await read('20261211021230_office_fuel_finance'));
  await exec(await read('20261211021300_office_fuel_import'));
  await exec(await read('20261214141031_driver_paid_fuel'));
  await exec('select rr_lease_private.wake_office_fuel()');
  assert.equal(await value('count(*)::int from test.wakes'), 0, 'absent fuel consent cannot wake worker');
  assert.equal(await value('public.rr_office_fuel_read_grant($1)',[randomUUID()]),null);
  assert.equal(await value('rr_lease_private.enable_office_fuel_import($1)',[randomUUID()]),false);
  assert.equal(await value('rr_lease_private.enable_office_fuel_import($1)',[owner]),true);
  job=await claim();
  assert.ok(+new Date(job.from_at)<+new Date(job.through_at));
  assert.equal(await value("schedule from test.cron where name='rr-office-fuel-import'"),'* * * * *','only the private eligibility check runs each minute');

  assert.equal((await value('public.rr_office_fuel_read_grant($1)',[job.lease_id])).sender,office);
  const ownerReceipt=fixture('200000000001','Arben Oruci','228','owner receipt');
  const driverReceipt=fixture('200000000002','Shkumbin Hasangjekaj','0806','leased operator receipt'.repeat(2500));
  assert.equal((await record(ownerReceipt)).status,'filed');
  assert.equal((await record(driverReceipt)).status,'filed');
  assert.equal((await record(ownerReceipt)).status,'duplicate');
  assert.equal(await readyCount(),2);
  const verified = (await query(`select d.operator_id, d.sha256, encode(sha256(string_agg(c.bytes,''::bytea order by c.chunk_index)),'hex') as actual
    from public.rr_lease_wallet_documents d join rr_lease_private.wallet_chunks c on c.document_id=d.id group by d.id`)).rows;
  assert.deepEqual(new Set(verified.map(row=>row.operator_id)),new Set([ownerWorkspace,leasedWorkspace]));
  assert.ok(verified.every(row=>row.sha256===row.actual),'stored metadata matches bytes');
  const originalParts=await value('count(*)::int from rr_lease_private.wallet_chunks c join public.rr_lease_wallet_documents d on d.id=c.document_id where d.operator_id=$1',[leasedWorkspace]);
  assert.ok(originalParts>=2,'multi-chunk receipt reconstructed completely');
  const deniedId=randomUUID();
  await assert.rejects(()=>value('public.rr_office_fuel_record($1,$2::jsonb)',[deniedId,JSON.stringify(ownerReceipt)]));

  const conflict = fixture('200000000003','Shkumbin Hasangjekaj','228','conflicting driver and truck');
  assert.equal((await record(conflict)).status,'review');
  const changed = fixture('200000000001','Arben Oruci','228','changed PDF same transaction');
  changed.sourceRef += ':corrected';
  assert.equal((await record(changed)).status,'review');
  assert.equal(await readyCount(),2,'a conflict cannot replace a stored original');
  assert.equal(await value('count(*)::int from public.rr_lease_owner_expenses'),0,'no implied payer or authorization');
  assert.equal(await value('count(*)::int from public.rr_lease_adjustments'),0,'no speculative settlement adjustments');
  assert.equal(await value("count(*)::int from rr_lease_private.intake_review where attachment_ref like 'native-fuel-finance%' and resolved_at is null"),2);
  assert.equal(await value("count(*)::int from rr_lease_private.intake_review where attachment_ref like 'native-fuel-receipt%' and resolved_at is null"),2);
  const checkpoint = await value('checked_through from ' + control);
  await value('public.rr_office_fuel_finish($1,false)',[job.lease_id]);
  assert.equal(+new Date(await value('checked_through from ' + control)), +new Date(checkpoint),'partial run retains checkpoint');
  await exec('update ' + control + " set next_run_at=now()-interval '1 minute'");
  job=await claim();
  assert.equal((await record(ownerReceipt)).status,'duplicate');
  await value('public.rr_office_fuel_finish($1,true)',[job.lease_id]);
  const localScheduledTime=await value("to_char(next_run_at at time zone 'America/Chicago','HH24:MI') from " + control);
  assert.equal(localScheduledTime,'00:57','steady-state next scan follows the Chicago local clock');
  assert.equal(+new Date(await value('checked_through from '+control)),+new Date(job.through_at),'completed run advances window');
  assert.equal(await readyCount(),2);
  assert.equal(await value('public.rr_office_fuel_read_grant($1)',[job.lease_id]),null,'finished lease cannot load a credential');
  // A known card is scoped to the operator and validity period. A closed or
  // already shared statement never gains a new deduction from an import.
  await exec('update ' + control + " set next_run_at=now()-interval '1 minute'");
  job=await claim();
  const seeds=(await query("select operator_id,id from public.rr_lease_wallet_documents where is_current")).rows;
  for (const seed of seeds) {
    await query(`insert into rr_lease_private.office_fuel_payers
      (carrier_user_id,operator_id,brand,last4,valid_from,evidence_document_id)
      values($1,$2,'MASTERCARD','1234','2025-11-03',$3)`,[owner,seed.operator_id,seed.id]);
  }
  const known = (id,driver,truck) => ({...fixture(id,driver,truck,'verified vendor '+id),issuedOn:'2025-11-04',
    paymentMethod:{brand:'MASTERCARD',last4:'1234'},gallons:20.2,defGallons:1.1});
  const a=known('200000000004','Arben Oruci','228');
  const b=known('200000000005','Shkumbin Hasangjekaj','0806');
  await query("insert into public.rr_lease_settlements(operator_id,week_start) values($1,'2025-11-03')",[leasedWorkspace]);
  assert.equal((await record(a)).finance,'booked');
  assert.equal((await record(b)).finance,'booked');
  assert.equal((await record(a)).finance,'existing');
  assert.equal((await record(b)).finance,'existing');
  assert.equal(await value('count(*)::int from public.rr_lease_owner_expenses where amount_cents=19785'),1);
  assert.equal(await value("count(*)::int from public.rr_lease_adjustments where intake_status='DRAFT' and amount_cents=-19785"),1);

  // An unfamiliar card stays uncharged. Once the owner verifies the method,
  // retries link the same original and count the driver's payment only once.
  const personal={...known('200000000007','Shkumbin Hasangjekaj','0806'),paymentMethod:{brand:'VISA',last4:'0098'}};
  const first=await record(personal);
  assert.equal(first.status,'filed');
  assert.equal(first.finance,'review');
  assert.equal(await value("count(*)::int from public.rr_lease_adjustments where wallet_document_id=$1",[first.document_id]),0);
  await query(`insert into rr_lease_private.office_fuel_payers
    (carrier_user_id,operator_id,brand,last4,valid_from,evidence_document_id,paid_by)
    values($1,$2,'VISA','0098','2025-11-04',$3,'operator')`,[owner,leasedWorkspace,first.document_id]);
  for(const finance of ['booked','existing']){
    const replay=await record(personal);
    assert.deepEqual(replay,{status:'duplicate',document_id:first.document_id,finance});
  }
  assert.deepEqual((await query(`select paid_by,amount_cents,settlement_effect_cents,intake_status from public.rr_lease_adjustments
    where operator_id=$1 and wallet_document_id=$2 and evidence_reference=$3`,[leasedWorkspace,first.document_id,personal.reference])).rows,
    [{paid_by:'operator',amount_cents:19785,settlement_effect_cents:0,intake_status:'DRAFT'}]);
  assert.equal(await value('sum(settlement_effect_cents)::int from public.rr_lease_adjustments'),-19785,'only carrier-paid fuel reduces the check');
  assert.equal(await value("retry_after is null from rr_lease_private.office_fuel_items where source_ref=$1",[personal.sourceRef]),true);
  assert.equal(await value(`count(*)::int from rr_lease_private.intake_review where source_ref=$1 and attachment_ref='native-fuel-finance'
    and resolved_at is not null and wallet_document_id=$2`,[personal.sourceRef,first.document_id]),1);
  await query("insert into rr_lease_private.freight_week_deliveries(operator_id,week_start,revision,status) values($1,'2025-11-03',1,'accepted')",[leasedWorkspace]);
  assert.equal((await record(personal)).finance,'existing','replays preserve an existing entry on a shared statement');
  const frozen=await record(known('200000000006','Shkumbin Hasangjekaj','0806'));
  assert.equal(frozen.status,'filed');
  assert.equal(frozen.finance,'review','a shared statement cannot change');
  assert.equal(await value('count(*)::int from public.rr_lease_adjustments'),2);
  assert.equal(await readyCount(),6);
  await value('public.rr_office_fuel_finish($1,true)',[job.lease_id]);
  await exec("update rr_lease_private.operator_mail_sender set subject_id='changed-subject'");
  assert.equal(await value('rr_lease_private.office_fuel_carrier()'),null,'identity change disables authorization');
  assert.equal(await value("has_function_privilege('authenticated','public.rr_office_fuel_record(uuid,jsonb)','execute')"),false);
  assert.equal(await value("has_function_privilege('anon','public.rr_office_fuel_claim(text)','execute')"),false);
  console.log('Verified fuel consent, exclusive claims, two wallets, PDF checksums, duplicate retries, conflict review, financial isolation and checkpoint recovery.');
} finally {
  await db.close();
}
