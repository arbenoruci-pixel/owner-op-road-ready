begin;
set local lock_timeout='5s';

-- PostgreSQL wraps base64 at 76 characters. A 49,152-byte original chunk
-- therefore becomes 66,398 characters, exceeding the existing 65,536-character
-- upload contract. Canonicalize only this caller's encoding; the bytes, chunk
-- limits, source ownership and original SHA verification remain unchanged.
do $migration$
declare
  target regprocedure := 'public.rr_lease_step2c_assign_execute(text,text,uuid,uuid,text,text,jsonb,text,text,uuid,bigint,text,text)'::regprocedure;
  old_call constant text := $old$perform public.rr_lease_put_chunk(d,part,encode(substring(a.original from part*49152+1 for 49152),'base64'));$old$;
  new_call constant text := $new$perform public.rr_lease_put_chunk(d,part,translate(encode(substring(a.original from part*49152+1 for 49152),'base64'),chr(10),''));$new$;
  old_body text;
  definition text;
  new_body text;
  old_owner oid;
  old_acl aclitem[];
  old_security_definer boolean;
  old_config text[];
begin
  select p.prosrc,pg_get_functiondef(p.oid),p.proowner,p.proacl,p.prosecdef,p.proconfig
    into strict old_body,definition,old_owner,old_acl,old_security_definer,old_config
    from pg_proc p where p.oid=target;
  if md5(old_body)<>'05f2e57cca4feda6f0b519dfa6972a13' then
    raise exception 'Unexpected Intake assignment routine version';
  end if;
  if length(old_body)-length(replace(old_body,old_call,''))<>length(old_call) then
    raise exception 'Expected one original-document chunk encoding call';
  end if;
  new_body:=replace(old_body,old_call,new_call);
  if md5(new_body)<>'f858ce776447381db655cfc1627043d9' then
    raise exception 'Unexpected Intake encoding patch';
  end if;
  execute replace(definition,old_body,new_body);
  if not exists(select 1 from pg_proc p where p.oid=target
      and p.prosrc=new_body and p.proowner=old_owner
      and p.proacl is not distinct from old_acl
      and p.prosecdef=old_security_definer
      and p.proconfig is not distinct from old_config) then
    raise exception 'Intake routine privileges or configuration changed';
  end if;
end $migration$;

commit;
