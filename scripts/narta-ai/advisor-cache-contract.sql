-- Disposable database only. The provider never runs in this contract.
begin;
insert into rr_ai_private.control(owner_id,token_hash,enabled)
 values('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'),true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare key_ text:=repeat('b',64); claim_ uuid:='00000000-0000-4000-8000-000000000010';
 other_ uuid:='00000000-0000-4000-8000-000000000011'; advice_ jsonb:='{"risk":"Risk","recommended":"Review evidence","alternative":"Ask dispatch","proof":"Current record","draft":""}';
begin
 if public.rr_company_ai_advice_claim(repeat('c',64),key_,claim_) is not null then raise exception 'Wrong server token accepted';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),key_,claim_)->>'status'<>'acquired' then raise exception 'Initial claim failed';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),key_,other_)->>'status'<>'pending' then raise exception 'Duplicate claim allowed';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),key_,claim_)->>'status'<>'pending' then raise exception 'Same claim replay allowed';end if;
 if public.rr_company_ai_advice_finish(repeat('a',64),key_,other_,advice_) then raise exception 'Other claim wrote result';end if;
 if public.rr_company_ai_advice_release(repeat('a',64),key_,other_) then raise exception 'Other claim released';end if;
 if public.rr_company_ai_advice_finish(repeat('a',64),key_,claim_,advice_||'{"send":true}') then raise exception 'Unexpected action accepted';end if;
 if public.rr_company_ai_advice_finish(repeat('a',64),key_,claim_,advice_||'{"risk":""}') then raise exception 'Empty guidance accepted';end if;
 if not public.rr_company_ai_advice_finish(repeat('a',64),key_,claim_,advice_) then raise exception 'Completion failed';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),key_,other_)->'advice' is distinct from advice_ then raise exception 'Saved result not reused';end if;
 if public.rr_company_ai_advice_finish(repeat('a',64),key_,claim_,advice_) then raise exception 'Completed result overwritten';end if;
 if public.rr_company_ai_advice_release(repeat('a',64),key_,claim_) then raise exception 'Completed cache released';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),repeat('d',64),other_)->>'status'<>'acquired' then raise exception 'Changed evidence not distinct';end if;
 if not public.rr_company_ai_advice_release(repeat('a',64),repeat('d',64),other_) then raise exception 'Known pre-provider failure could not release';end if;
 if public.rr_company_ai_advice_claim(repeat('a',64),repeat('d',64),claim_)->>'status'<>'acquired' then raise exception 'Safely released evidence unavailable';end if;
end $$;
reset role;
-- An unresolved attempt remains held even after its original request expired.
update rr_ai_private.advice_cache set created_at=now()-interval '30 days' where completed_at is null;
set local role authenticated;
do $$begin
 if public.rr_company_ai_advice_claim(repeat('a',64),repeat('d',64),'00000000-0000-4000-8000-000000000012')->>'status'<>'pending' then raise exception 'Unknown result expired into duplicate inference';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
 if public.rr_company_ai_advice_claim(repeat('a',64),repeat('b',64),'00000000-0000-4000-8000-000000000012') is not null then raise exception 'Another owner read or claimed advice';end if;
 if public.rr_company_ai_advice_release(repeat('a',64),repeat('d',64),'00000000-0000-4000-8000-000000000010') then raise exception 'Another owner released advice';end if;
end $$;
reset role;
do $$begin
 if has_table_privilege('authenticated','rr_ai_private.advice_cache','select') or has_table_privilege('authenticated','rr_ai_private.advice_cache','insert') then raise exception 'Private advice table exposed';end if;
 if has_function_privilege('anon','public.rr_company_ai_advice_claim(text,text,uuid)','execute') then raise exception 'Anonymous advice access';end if;
 if has_function_privilege('authenticated','rr_ai_private.advice_owner(text)','execute') then raise exception 'Private authorization helper exposed';end if;
end $$;
rollback;
