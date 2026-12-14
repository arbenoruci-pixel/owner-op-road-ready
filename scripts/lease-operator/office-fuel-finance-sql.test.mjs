import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('book once on matching evidence and keep unverified or closed-week charges out of the ledgers', async () => {
  const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
  const db = new PGlite();
  const carrier=randomUUID(), owner=randomUUID(), driver=randomUUID(), st=randomUUID();
  const sql=(q,args=[])=>db.query(q,args);
  const result=async(q,args=[])=>Object.values((await sql(q,args)).rows[0])[0];
  const enter=async(operator,doc,ref,date,method='1234',cents=43900,brand='Mastercard')=> result(
    'select rr_lease_private.office_fuel_finance($1,$2,$3,$4)',[carrier,operator,doc,
      {reference:ref,issuedOn:date,amountCents:cents,paymentMethod:{brand,last4:method}}]);
  const wallet=async(op,ref,date)=>{
    const id=randomUUID();
    await sql("insert into public.rr_lease_wallet_documents values($1,$2,'fuel_receipt',true,true,$3,$4,'original')",[id,op,date,ref]);return id;
  };
  try {
    await db.exec(`
      create role anon;create role authenticated;create role service_role;
      create schema auth;create schema rr_lease_private;create table auth.users (id uuid primary key);
      create table public.rr_lease_operators (id uuid primary key,carrier_user_id uuid,company_archived_at timestamptz,workspace_kind text);
      create table public.rr_lease_wallet_documents(id uuid primary key,operator_id uuid,category text,is_ready boolean,is_current boolean,issued_on date,slot_key text,title text,unique(operator_id,id));
      create table public.rr_lease_owner_expenses(id uuid default gen_random_uuid(),operator_id uuid,purchased_on date,kind text,amount_cents bigint,evidence_reference text,wallet_document_id uuid,reverses_id uuid);
      create table public.rr_lease_settlements(id uuid,operator_id uuid,week_start date,status text);
      create table public.rr_lease_settlement_snapshots(settlement_id uuid primary key,operator_id uuid);
      create table public.rr_lease_freight_payments(operator_id uuid,week_start date,primary key(operator_id,week_start));
      create table public.rr_lease_adjustments(id uuid default gen_random_uuid(),operator_id uuid,settlement_id uuid,kind text,paid_by text,amount_cents bigint,description text,evidence_reference text,wallet_document_id uuid,intake_status text);
      create table rr_lease_private.freight_fuel_deferrals(receipt_id uuid,operator_id uuid,week_start date,purchased_on date);
      create table rr_lease_private.freight_week_deliveries(operator_id uuid,week_start date);
      create table rr_lease_private.shared_fuel_references(carrier_user_id uuid,reference text,ledger text,entry_id uuid,unique(carrier_user_id,reference));
      create function rr_lease_private.office_fuel_carrier() returns uuid language sql as $$select '${carrier}'::uuid$$;
      create function public.rr_lease_record_owner_expense(uuid,date,text,bigint,text,text,uuid) returns uuid language sql as $$
        insert into public.rr_lease_owner_expenses(operator_id,purchased_on,kind,amount_cents,evidence_reference,wallet_document_id)
        values($1,$2,$3,$4,$6,$7) returning id$$;
      create function rr_lease_private.reserve() returns trigger language plpgsql as $$begin
        insert into rr_lease_private.shared_fuel_references values('${carrier}',new.evidence_reference,tg_table_name,new.id);
        return new; end$$;
      create trigger reserve_owner after insert on public.rr_lease_owner_expenses for each row execute function rr_lease_private.reserve();
      create trigger reserve_adjustment after insert on public.rr_lease_adjustments for each row execute function rr_lease_private.reserve();
    `);
    await db.exec(await readFile(new URL('../../supabase/migrations/20261211021230_office_fuel_finance.sql',import.meta.url),'utf8'));
    await sql('insert into auth.users values($1)',[carrier]);
    for (const [op,kind] of [[owner,'carrier'],[driver,'leased']]) {
      await sql('insert into rr_lease_operators values($1,$2,null,$3)',[op,carrier,kind]);
      const proof=await wallet(op,'previous','2025-01-01');
      await sql(`insert into rr_lease_private.office_fuel_payers
        (carrier_user_id,operator_id,brand,last4,valid_from,evidence_document_id)
        values($1,$2,'MASTERCARD','1234','2025-01-01',$3)`,[carrier,op,proof]);
    }
    // Dated assignments created before the upgrade remain carrier-paid.
    await db.exec(await readFile(new URL('../../supabase/migrations/20261214141031_driver_paid_fuel.sql',import.meta.url),'utf8'));
    assert.equal(await result("select count(*) from rr_lease_private.office_fuel_payers where paid_by='carrier'"),2);
    const date='2025-01-07';
    const own=await wallet(owner,'mudflap:t1',date);
    assert.equal(await enter(owner,own,'mudflap:t1',date),'booked');
    assert.equal(await enter(owner,own,'mudflap:t1',date),'existing');
    assert.equal(await enter(owner,own,'mudflap:t1',date,'1234',10),'conflict');
    assert.equal(await result('select amount_cents from public.rr_lease_owner_expenses'),43900);
    const leased=await wallet(driver,'mudflap:t2',date);
    assert.equal(await enter(driver,leased,'mudflap:t2',date),'review');
    await sql("insert into public.rr_lease_settlements values($1,$2,'2025-01-06','draft')",[st,driver]);
    assert.equal(await enter(driver,leased,'mudflap:t2',date,'0001'),'review');
    await sql("insert into rr_lease_private.freight_week_deliveries values($1,'2025-01-06')",[driver]);
    assert.equal(await enter(driver,leased,'mudflap:t2',date),'review');
    await db.exec('delete from rr_lease_private.freight_week_deliveries');
    assert.equal(await enter(driver,leased,'mudflap:t2',date),'booked');
    assert.deepEqual((await sql('select amount_cents,paid_by,intake_status from public.rr_lease_adjustments')).rows,[{amount_cents:-43900,paid_by:'carrier',intake_status:'DRAFT'}]);
    assert.equal(await enter(driver,leased,'mudflap:t2',date),'existing');
    const cross=await wallet(driver,'mudflap:t1',date);
    assert.equal(await enter(driver,cross,'mudflap:t1',date),'conflict');
    const noCard=await wallet(owner,'mudflap:t3',date);
    await sql("update rr_lease_private.office_fuel_payers set valid_until='2025-01-05' where operator_id=$1",[owner]);
    assert.equal(await enter(owner,noCard,'mudflap:t3',date),'review');
    assert.equal(await result('select count(*) from rr_lease_private.shared_fuel_references'),2);

    const proof=await wallet(driver,'mudflap:t4',date);
    const assign=(payer,from,until)=>sql(`insert into rr_lease_private.office_fuel_payers
      (carrier_user_id,operator_id,brand,last4,valid_from,valid_until,evidence_document_id,paid_by)
      values($1,$2,'MASTERCARD','0098',$3,$4,$5,$6)`,[carrier,driver,from,until,proof,payer]);
    await assign('operator',date,'2025-01-09');
    const personal=()=>enter(driver,proof,'mudflap:t4',date,'0098');
    assert.equal(await enter(driver,proof,'mudflap:t4',date,'0098',43900,'VISA'),'review','last four alone do not identify a card');
    assert.equal(await enter(owner,noCard,'mudflap:t3',date,'0098'),'review','a personal assignment is operator-specific');
    for(const [ref,day] of [['mudflap:t5','2025-01-06'],['mudflap:t6','2025-01-10']]){
      const id=await wallet(driver,ref,day);
      assert.equal(await enter(driver,id,ref,day,'0098'),'review','outside the evidence interval');
    }
    await sql("insert into public.rr_lease_freight_payments values($1,'2025-01-06')",[driver]);
    assert.equal(await personal(),'review','recorded payment freezes an otherwise draft week');
    await db.exec('delete from public.rr_lease_freight_payments');
    await sql('insert into public.rr_lease_settlement_snapshots values($1,$2)',[st,driver]);
    assert.equal(await personal(),'review','issued snapshots remain intact');
    await db.exec('delete from public.rr_lease_settlement_snapshots');
    assert.equal(await personal(),'booked');
    assert.equal(await personal(),'existing');
    assert.equal(await enter(driver,proof,'mudflap:t4',date,'1234'),'conflict','a replay cannot switch an existing expense to a carrier deduction');
    assert.equal(await enter(driver,proof,'mudflap:t4',date,'0098',43899),'conflict','do not reuse a transaction at another price');
    assert.deepEqual((await sql('select amount_cents,paid_by,intake_status from public.rr_lease_adjustments where wallet_document_id=$1',[proof])).rows,
      [{amount_cents:43900,paid_by:'operator',intake_status:'DRAFT'}]);
    await assign('carrier','2025-01-08','2025-01-08');
    const collision=await wallet(driver,'mudflap:t7','2025-01-08');
    assert.equal(await enter(driver,collision,'mudflap:t7','2025-01-08','0098'),'review','conflicting card assignments cannot trigger a deduction');
    assert.equal(await result('select count(*) from rr_lease_private.shared_fuel_references'),3);

    // A later purchase uses the dated assignment even when the office has
    // explicitly deferred that receipt into the following settlement.
    const next=randomUUID(),later=await wallet(driver,'mudflap:t8','2025-01-09');
    await sql(`insert into rr_lease_private.freight_fuel_deferrals(receipt_id,operator_id,purchased_on,week_start)
      values($1,$2,'2025-01-09','2025-01-13')`,[later,driver]);
    const deferred=()=>enter(driver,later,'mudflap:t8','2025-01-09','0098');
    assert.equal(await deferred(),'review','missing draft in the assigned week');
    await sql("insert into public.rr_lease_settlements values($1,$2,'2025-01-13','draft')",[next,driver]);
    assert.equal(await deferred(),'booked');
    assert.equal(await deferred(),'existing');
    assert.equal(await result("select settlement_id from public.rr_lease_adjustments where wallet_document_id=$1 and paid_by='operator'",[later]),next);
  } finally { await db.close(); }
});
