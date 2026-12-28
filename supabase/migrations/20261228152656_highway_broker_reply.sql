-- Extend the sender exception only. Preserve recipient, owner and snapshot checks.
do $migration$
declare
  original text := pg_get_functiondef('rr_dispatch_private.broker_mail_route_store(uuid,text,text,jsonb,text)'::regprocedure);
  anchor text := $anchor$(p_thread->>'source'='iel_signed' and p_thread->>'sender'='do-not-reply@intxlog.io'$anchor$;
begin
  if position('highway_tender' in original)>0 then return; end if;
  if array_length(string_to_array(original,anchor),1)<>2 then raise exception 'Unexpected broker route validation'; end if;
  execute replace(original,anchor,$addition$(p_thread->>'source'='highway_tender'
        and p_thread->>'sender'='no-reply@highway.com'
        and scope_<>'highway.com'
        and p_thread->'to'=jsonb_build_array(p_broker)
        and p_thread->>'subject' ~ '^Re: .+ Rate Confirmation for order: '
        and right(p_thread->>'subject',length(' Rate Confirmation for order: '||p_load_number))=' Rate Confirmation for order: '||p_load_number
        and exists(select from public.rr_lease_documents d where d.load_id=p_load_id
          and d.kind='ratecon' and d.is_ready and d.is_current)) or $addition$||anchor);
end $migration$;