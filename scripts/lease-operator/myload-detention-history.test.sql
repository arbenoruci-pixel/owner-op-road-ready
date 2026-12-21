-- Run after myload_detention_history. Bind evidence fixtures directly to the
-- deployed projection so the test cannot drift from its real classification.
do $regression$
declare
  src text;
  fragment text;
  row_result record;
  total int := 0;
begin
  select prosrc into strict src from pg_proc
    where oid='rr_ai_private.myload_dispatch(public.rr_lease_loads)'::regprocedure;
  fragment := ', tagged as (' || split_part(split_part(src, ', tagged as (', 2), '  ) inbox', 1);
  if position('from ordered' in fragment)=0 then
    raise exception 'Detention history classifier not installed';
  end if;
  for row_result in execute $cases$
with cases(label, finished, denial_direct, extra_time, extra_q, expected) as (values
  ('final denial',true,true,1,'Please send the detention dollar amount you are looking for.', 'denied'),
  ('same timestamp',true,true,2,'Please send the detention amount.', 'review'),
  ('reopened',true,true,3,'Please send the detention amount.', 'review'),
  ('pending payment',true,true,1,'Detention payment pending.', 'review'),
  ('prior approval',true,true,1,'Detention approved for $250.', 'review'),
  ('distinct stop',true,true,1,'Please send the pickup detention amount.', 'review'),
  ('dispute',true,true,3,'Please dispute detention.', 'review'),
  ('active trip',false,true,1,'Please send the detention dollar amount.', 'review'),
  ('uncertain source',true,false,1,'Please send the detention dollar amount.', 'review'),
  ('mixed direction',true,true,2,'Detention has been denied. Send proof to appeal.', 'review'),
  ('unrelated layover',true,true,3,'Layover requested.', 'denied')
)
select label, expected, case when detention then 'review' when denial then 'denied' else 'na' end observed,
  case when label='unrelated layover' then layover else not layover end layover_ok
from cases c cross join lateral (
    with excerpts(received_at,q,direct,finished) as (values
      (2,'Detention has been denied.',c.denial_direct,c.finished),
      (extra_time,extra_q,true,c.finished)
    )$cases$ || fragment || $finish$
) projection$finish$
  loop
    total := total+1;
    if row_result.observed is distinct from row_result.expected or row_result.layover_ok is not true then
      raise exception 'Incorrect detention classification in case %', row_result.label;
    end if;
  end loop;
  if total<>11 then raise exception 'Expected 11 detention checks, got %',total; end if;
end
$regression$;
