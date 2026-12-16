-- Run after the migration, using a migration owner. No table edits.
do $test$
declare
  item record;
begin
  for item in select * from (values
    ('2026-12-14'::date,null::timestamptz,'2026-12-14'::date),
    ('2026-12-20',null,'2026-12-14'),
    ('2026-12-21',null,null),
    ('2026-12-21','2026-12-21T17:59:59.999999Z','2026-12-14'),
    ('2026-12-21','2026-12-21T18:00:00Z','2026-12-21'),
    ('2026-12-21','2026-12-21T13:01:00-05','2026-12-21'),
    ('2026-12-22',null,'2026-12-21'),
    ('2027-03-15','2027-03-15T16:59:59Z','2027-03-08'),
    ('2027-03-15','2027-03-15T17:00:00Z','2027-03-15'),
    ('2027-11-08','2027-11-08T17:59:59Z','2027-11-01'),
    ('2027-11-08','2027-11-08T18:00:00Z','2027-11-08')
  ) t(day_,event_,expected) loop
    if rr_lease_private.freight_cycle_day(item.day_,item.event_) is distinct from item.expected then
      raise exception 'Freight cutoff mismatch on % with %',item.day_,item.event_;
    end if;
  end loop;
  if rr_lease_private.freight_receipt_instant('2026-11-30','2026-11-30T12:00:00') is not null
     or rr_lease_private.freight_receipt_instant('2026-11-30','2026-12-01T12:00:00Z') is not null then
    raise exception 'Reject ambiguous receipt clocks';
  end if;
end $test$;
