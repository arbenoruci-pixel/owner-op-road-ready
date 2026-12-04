-- Isolated DB fixture. All earnings and documents are synthetic.
begin;
do $$
declare
  carrier uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); driver uuid:=gen_random_uuid();
  own uuid; leased uuid; eligible uuid; evidence uuid; raw bytea:='fixture'; n integer;
begin
  insert into auth.users(id,email,email_confirmed_at) values
    (carrier,'owner@own-pay.test',now()),(outsider,'other@own-pay.test',now()),(driver,'driver@own-pay.test',now());
  insert into public.rr_lease_operators(carrier_user_id,workspace_kind,share_bps,company_name,driver_name)
    values (carrier,'carrier',10000,'Owner','Owner') returning id into own;
  insert into public.rr_lease_operators(carrier_user_id,driver_user_id,company_name,driver_name)
    values (carrier,driver,'Other workspace','Contractor') returning id into leased;
  perform set_config('test.own_pay.owner',carrier::text,true);
  perform set_config('test.own_pay.operator',own::text,true);
  perform set_config('test.own_pay.outsider',outsider::text,true);
  perform set_config('test.own_pay.driver',driver::text,true);
  perform set_config('test.own_pay.leased',leased::text,true);

  insert into public.rr_lease_loads(operator_id,broker_name,load_number,load_type,status,amazon_trip_id,
      cancelled_at,gross_cents,share_bps) values
    (own,'Amazon Relay','TONU-A','TONU','cancelled','OWNPAY-A','2026-11-30 04:00Z',17500,10000) returning id into eligible;
  insert into public.rr_lease_amazon_import_rows(carrier_user_id,operator_id,load_id,source_kind,report_status,
      amazon_trip_id,amount_cents,event_date,source_ref,csv_sha256,verified_at,verified_by)
    values(carrier,own,eligible,'RELAY_CSV','TONU','OWNPAY-A',17500,'2026-11-29','own-pay:fixture',repeat('a',64),now(),carrier);
  for n in 1..2 loop
    evidence:=public.rr_lease_wallet_begin(own,'fuel.own-pay-'||n,'fuel_receipt','Fuel','receipt.pdf',
      'application/pdf',length(raw),encode(sha256(raw),'hex'),'own-pay:receipt:'||n,'Test owner assignment',
      case n when 1 then date '2026-11-27' else date '2026-12-03' end);
    perform public.rr_lease_wallet_put_chunk(evidence,0,encode(raw,'base64'));perform public.rr_lease_wallet_finish(evidence);
    if n=1 then
      perform public.rr_lease_record_owner_expense(own,'2026-11-27','fuel',4000,'Test fuel','own-pay:cost',evidence);
    end if;
  end loop;
end $$;

set local role authenticated;
do $$
declare
  own uuid:=current_setting('test.own_pay.operator')::uuid;
  actor uuid; r record; expected jsonb; n int:=0;
begin
  assert not has_function_privilege('anon','public.rr_lease_own_pay_weeks(uuid)','execute');
  perform set_config('request.jwt.claim.sub',current_setting('test.own_pay.owner'),true);
  for r in select * from public.rr_lease_own_pay_weeks(own) loop
    n:=n+1;
    expected:=public.rr_lease_step3_company_summary(r.week_start);
    assert r.gross_cents=(expected->>'ownGrossCents')::numeric
       and r.expense_cents=(expected->>'recordedOwnExpensesCents')::numeric
       and r.margin_cents=(expected->>'ownRecordedMarginCents')::numeric;
    if n=1 then
      assert r.week_start=date '2026-11-30' and not r.has_recorded_amounts and r.margin_cents=0;
    else
      assert r.week_start=date '2026-11-23' and r.has_recorded_amounts and r.margin_cents=13500;
    end if;
  end loop;
  assert n=2;
  begin
    perform public.rr_lease_own_pay_weeks(current_setting('test.own_pay.leased')::uuid);
    raise exception 'Leased workspace accepted';
  exception when insufficient_privilege then null; end;
  foreach actor in array array[current_setting('test.own_pay.driver')::uuid,current_setting('test.own_pay.outsider')::uuid] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    begin
      perform public.rr_lease_own_pay_weeks(own);
      raise exception 'Foreign workspace accepted';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
rollback;
