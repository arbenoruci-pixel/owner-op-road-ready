-- Extend the set of admissible BOL findings. The existing claim and current
-- document checks still apply. No jobs, approvals or mail are created here.
begin;
set local lock_timeout='4s';
create or replace function rr_ai_private.bol_rate_finish(p_claim uuid,p_token text,p_status text,p_issues jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if coalesce(p_token,'')!~'^[0-9a-f]{64}$' or coalesce(p_status,'') not in ('review','clear','unclear','budget','unavailable')
   or jsonb_typeof(p_issues) is distinct from 'array' then return false;end if;
 if jsonb_array_length(p_issues)>8 or (p_status='review')<>(jsonb_array_length(p_issues)>0)
  or exists(select from jsonb_array_elements(p_issues) x where jsonb_typeof(x)<>'object'
   or not (x ?& array['field','bol','rate','bolPage','ratePage'])
   or x-array['field','bol','rate','bolPage','ratePage']<>'{}'::jsonb
   or coalesce(x->>'field','') not in ('pickup','delivery','shipper','consignee','load_number','po_number','bol_number','commodity','weight','weight_check','pallets','pallets_handwritten','ship_date','delivery_date','equipment','document_type')
   or jsonb_typeof(x->'bol')<>'string' or jsonb_typeof(x->'rate')<>'string'
   or length(trim(x->>'bol')) not between 1 and 100 or length(trim(x->>'rate')) not between 1 and 100
   or coalesce(x->>'bolPage','')!~'^[1-9][0-9]{0,2}$' or coalesce(x->>'ratePage','')!~'^[1-9][0-9]{0,2}$'
   or (x->>'bolPage')::int>500 or (x->>'ratePage')::int>500)
 then return false;end if;
 update rr_ai_private.bol_rate_checks t set status=p_status,issues=p_issues
 where t.claim=p_claim and t.status='reading' and t.created_at>now()-interval '2 minutes'
  and exists(select from rr_ai_private.control c where c.singleton and c.owner_id=t.owner_id and c.token_hash=extensions.digest(p_token,'sha256'))
  and exists(select from rr_ai_private.active_bol_rate a where a.id=t.id);
 return found;
end $$;
revoke all on function rr_ai_private.bol_rate_finish(uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.bol_rate_finish(uuid,text,text,jsonb) to anon;
commit;
