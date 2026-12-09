-- Synthetic identities only. Every fixture and session is rolled back.
-- Run with the administrative database test role after the migration.
begin;
do $$
declare
 owner_a uuid:=gen_random_uuid(); owner_b uuid:=gen_random_uuid(); manager uuid:=gen_random_uuid();
 recipient uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); driver_workspace uuid:=gen_random_uuid();
 reservation uuid; invitation uuid; first_invitation uuid; cross_invitation uuid; manager_invitation uuid;
 attempt uuid:=gen_random_uuid(); session_id uuid:=gen_random_uuid(); other_session uuid:=gen_random_uuid();
 duplicate_id uuid:=gen_random_uuid(); metadata jsonb; response jsonb; p rr_lease_private.company_admin_activations;
 mailbox text:='manual-'||gen_random_uuid()::text||'@example.test'; duplicate_mail text:='duplicate-'||gen_random_uuid()::text||'@example.test';
 signature text; allowed text; role_name text; case_name text; fresh_user uuid; fresh_mail text; fresh_session uuid;
 i integer;
begin
 insert into auth.users(id,email,email_confirmed_at,role) values
   (owner_a,'owner-a-'||owner_a::text||'@example.test',now(),'authenticated'),
   (owner_b,'owner-b-'||owner_b::text||'@example.test',now(),'authenticated'),
   (manager,'manager-'||manager::text||'@example.test',now(),'authenticated'),
   (outsider,'outside-'||outsider::text||'@example.test',now(),'authenticated'),
   (duplicate_id,duplicate_mail,null,'authenticated');
 insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,company_name,driver_name) values
   (gen_random_uuid(),owner_a,'carrier',10000,'Activation fixture A','Owner A'),
   (gen_random_uuid(),owner_b,'carrier',10000,'Activation fixture B','Owner B'),
   (driver_workspace,owner_b,'leased',9200,'Activation driver fixture','Driver fixture');

 -- Owner/recipient and worker capabilities are separate; no private row is
 -- visible through ordinary Data API grants.
 for signature,allowed in values
   ('public.rr_company_activation_reserve(uuid,text)','authenticated'),
   ('public.rr_company_activation_issue(uuid,text)','authenticated'),
   ('public.rr_company_activation_finalize(uuid,uuid,uuid)','authenticated'),
   ('public.rr_company_activation_bind(uuid,uuid)','service_role'),
   ('public.rr_company_activation_claim(uuid,text,text,uuid)','service_role'),
   ('public.rr_company_activation_check(uuid,uuid)','service_role'),
   ('public.rr_company_activation_abort(uuid,uuid)','service_role')
 loop
   foreach role_name in array array['anon','authenticated','service_role'] loop
     assert has_function_privilege(role_name,signature,'execute')=(role_name=allowed),signature||' grants';
   end loop;
 end loop;
 foreach role_name in array array['anon','authenticated','service_role'] loop
   assert not has_table_privilege(role_name,'rr_lease_private.company_admin_activations','select,insert,update,delete');
   assert not has_function_privilege(role_name,'rr_lease_private.activation_has_data(uuid)','execute');
 end loop;

 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_a)::text,true);
 manager_invitation:=public.rr_company_invite_admin(owner_a,'manager-'||manager::text||'@example.test');
 perform set_config('request.jwt.claim.sub',manager::text,true);
 assert public.rr_company_accept_admin(manager_invitation)=owner_a;
 begin perform public.rr_company_activation_reserve(owner_a,mailbox); raise exception 'manager issued owner code';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',outsider::text,true);
 begin perform public.rr_company_activation_reserve(owner_a,mailbox); raise exception 'outsider issued owner code';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 begin perform public.rr_company_activation_reserve(owner_a,duplicate_mail); raise exception 'unknown duplicate adopted';
 exception when invalid_parameter_value then null; end;
 assert not exists(select from rr_lease_private.company_admin_activations where email=duplicate_mail);

 response:=public.rr_company_activation_reserve(owner_a,upper(mailbox));
 reservation:=(response->>'reservationId')::uuid; invitation:=(response->>'id')::uuid;
 assert response->>'email'=mailbox and response->>'userId' is null;
 assert not response ?| array['code','codeHash','code_hash','password','token'];
 metadata:=jsonb_build_object('rr_company_activation',jsonb_build_object('reservation_id',reservation,
   'owner_id',owner_a,'invite_id',response->>'originInviteId','nonce',response->>'nonce'));
 insert into auth.users(id,email,role,raw_app_meta_data) values(recipient,mailbox,'authenticated',metadata);
 -- Recover a lost Auth-create response only through exact trusted metadata.
 response:=public.rr_company_activation_reserve(owner_a,mailbox);
 assert (response->>'userId')::uuid=recipient;
 update auth.users set raw_app_meta_data=jsonb_set(metadata,'{rr_company_activation,nonce}','"wrong"') where id=recipient;
 begin perform public.rr_company_activation_bind(reservation,recipient); raise exception 'wrong nonce bound';
 exception when insufficient_privilege then null; end;
 update auth.users set raw_app_meta_data=metadata where id=recipient;
 response:=public.rr_company_activation_bind(reservation,recipient);
 assert (response->>'userId')::uuid=recipient;
 assert public.rr_company_activation_bind(reservation,recipient)=response;
 select * into p from rr_lease_private.company_admin_activations where id=reservation;

 -- Existing identity, session, provider, MFA, phone and application data all
 -- disqualify owner-visible first activation, even with matching metadata.
 update auth.users set email_confirmed_at=now() where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set email_confirmed_at=null,phone_confirmed_at=now() where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set phone_confirmed_at=null,phone='+15555550199' where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set phone=null,last_sign_in_at=now() where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set last_sign_in_at=null,banned_until=now()+interval '1 day' where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set banned_until=null,is_anonymous=true where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set is_anonymous=false,deleted_at=now() where id=recipient;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update auth.users set deleted_at=null where id=recipient;
 insert into auth.identities(user_id,provider_id,provider,identity_data) values(recipient,recipient::text,'google',jsonb_build_object('email',mailbox));
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from auth.identities where user_id=recipient;
 insert into auth.identities(user_id,provider_id,provider,identity_data) values(recipient,recipient::text,'email',jsonb_build_object('email',mailbox,'email_verified',true));
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from auth.identities where user_id=recipient;
 insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
   values(gen_random_uuid(),recipient,'totp','unverified',now(),now());
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from auth.mfa_factors where user_id=recipient;
 insert into auth.sessions(id,user_id,created_at) values(session_id,recipient,now());
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from auth.sessions where user_id=recipient;
 insert into auth.refresh_tokens(user_id) values(recipient::text);
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from auth.refresh_tokens where user_id=recipient::text;
 insert into rr_lease_private.operator_invites(operator_id,email) values(driver_workspace,mailbox);
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 delete from rr_lease_private.operator_invites where operator_id=driver_workspace;
 update public.rr_lease_operators set driver_user_id=recipient where id=driver_workspace;
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 update public.rr_lease_operators set driver_user_id=null where id=driver_workspace;
 perform set_config('request.jwt.claim.sub',owner_b::text,true);
 cross_invitation:=public.rr_company_invite_admin(owner_b,mailbox);
 assert not rr_lease_private.activation_user_eligible(p,recipient);
 assert public.rr_company_revoke_admin(owner_b,cross_invitation);
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 assert rr_lease_private.activation_user_eligible(p,recipient);

 response:=public.rr_company_activation_issue(reservation,repeat('a',64));
 assert (response->>'expiresAt')::timestamptz<=now()+interval '15 minutes';
 begin perform public.rr_company_activation_issue(reservation,repeat('b',64)); raise exception 'issue throttle absent';
 exception when sqlstate 'PT429' then null; end;
 for i in 1..5 loop
   assert (public.rr_company_activation_claim(invitation,mailbox,repeat('b',64),gen_random_uuid())->>'ok')::boolean=false;
 end loop;
 assert (select failures=5 and state='failed' and code_hash is null from rr_lease_private.company_admin_activations where id=reservation);
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('a',64),attempt)->>'ok')::boolean=false;
 update rr_lease_private.company_admin_activations set issued_at=now()-interval '20 seconds' where id=reservation;
 perform public.rr_company_activation_issue(reservation,repeat('c',64));
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('a',64),attempt)->>'ok')::boolean=false;
 update rr_lease_private.company_admin_activations set expires_at=now()-interval '1 second' where id=reservation;
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('c',64),attempt)->>'ok')::boolean=false;
 update rr_lease_private.company_admin_activations set issued_at=now()-interval '20 seconds' where id=reservation;
 perform public.rr_company_activation_issue(reservation,repeat('d',64));
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('d',64),attempt)->>'ok')::boolean=true;
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('d',64),gen_random_uuid())->>'ok')::boolean=false;
 assert (public.rr_company_activation_check(reservation,attempt)->>'ok')::boolean=true;
 begin perform public.rr_company_activation_reserve(owner_a,mailbox); raise exception 'live claim replaced';
 exception when invalid_parameter_value then null; end;

 -- An expired pre-Auth claim burns its proof, then reserve/bind can retry the
 -- same still-virgin identity without orphaning an Auth account.
 update rr_lease_private.company_admin_activations set claim_expires_at=now()-interval '1 second',issued_at=now()-interval '20 seconds' where id=reservation;
 response:=public.rr_company_activation_reserve(owner_a,mailbox);
 assert (response->>'userId')::uuid=recipient;
 perform public.rr_company_activation_bind(reservation,recipient);
 assert (select state='failed' from rr_lease_private.company_admin_activations where id=reservation);

 -- Renew expired invitations while preserving immutable Auth-create nonce.
 first_invitation:=invitation;
 update rr_lease_private.company_admin_memberships set expires_at=now()-interval '1 second' where id=invitation;
 response:=public.rr_company_activation_reserve(owner_a,mailbox);
 invitation:=(response->>'id')::uuid;
 assert invitation<>first_invitation and (response->>'userId')::uuid=recipient;
 assert (select origin_invite_id=first_invitation from rr_lease_private.company_admin_activations where id=reservation);
 perform public.rr_company_activation_bind(reservation,recipient);
 perform public.rr_company_activation_issue(reservation,repeat('e',64));
 attempt:=gen_random_uuid();
 assert (public.rr_company_activation_claim(invitation,mailbox,repeat('e',64),attempt)->>'ok')::boolean=true;
 update auth.users set email_confirmed_at=now(),last_sign_in_at=now() where id=recipient;
 insert into auth.sessions(id,user_id,created_at) values(session_id,recipient,now()),(other_session,outsider,now());
 assert (public.rr_company_activation_check(reservation,attempt)->>'ok')::boolean=false;
 assert (public.rr_company_activation_finalize(reservation,attempt,session_id)->>'ok')::boolean=false;
 perform set_config('request.jwt.claim.sub',recipient::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',recipient,'session_id',session_id)::text,true);
 assert (select count(*) from public.rr_company_my_offices())=0;
 assert (select count(*) from public.rr_company_pending_admin_invites())=0;
 begin perform public.rr_company_accept_admin(invitation); raise exception 'live claim separately accepted';
 exception when insufficient_privilege then null; end;
 assert (public.rr_company_activation_finalize(reservation,attempt,other_session)->>'ok')::boolean=false;
 assert (public.rr_company_activation_finalize(reservation,gen_random_uuid(),session_id)->>'ok')::boolean=false;
 update auth.sessions set created_at=now()-interval '1 day' where id=session_id;
 assert (public.rr_company_activation_finalize(reservation,attempt,session_id)->>'ok')::boolean=false;
 update auth.sessions set created_at=now() where id=session_id;
 assert (select status='pending' and member_id is null from rr_lease_private.company_admin_memberships where id=invitation);
 assert (public.rr_company_activation_finalize(reservation,attempt,session_id)->>'ok')::boolean=true;
 assert (public.rr_company_activation_finalize(reservation,attempt,session_id)->>'ok')::boolean=true;
 assert (select count(*) from public.rr_company_my_offices() where owner_id=owner_a)=1;
 assert (select state='complete' and code_hash is null from rr_lease_private.company_admin_activations where id=reservation);
 assert (select status='active' and member_id=recipient from rr_lease_private.company_admin_memberships where id=invitation);

 -- Scope remains after revocation and after a future email-based invitation.
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 assert public.rr_company_revoke_admin(owner_a,invitation);
 perform set_config('request.jwt.claim.sub',owner_b::text,true);
 cross_invitation:=public.rr_company_invite_admin(owner_b,mailbox);
 insert into rr_lease_private.operator_invites(operator_id,email) values(driver_workspace,mailbox);
 perform set_config('request.jwt.claim.sub',recipient::text,true);
 assert (select count(*) from public.rr_company_pending_admin_invites())=0;
 begin perform public.rr_company_accept_admin(cross_invitation); raise exception 'managed user escaped company';
 exception when insufficient_privilege then null; end;
 assert public.rr_lease_claim_membership()=0;
 assert (select driver_user_id is null from public.rr_lease_operators where id=driver_workspace);
 assert (select count(*) from public.rr_company_my_offices())=0;

 -- Failure, revocation, successful independent mailbox verification and
 -- recipient-only recovery are isolated fixtures of the same real RPC flow.
 foreach case_name in array array['abort_retry','failed_recovery','active_recovery','expired_recovery','mailbox_verified','revoked','owner_banned','inviter_revoked'] loop
   fresh_user:=gen_random_uuid(); fresh_session:=gen_random_uuid(); attempt:=gen_random_uuid();
   fresh_mail:=case_name||'-'||fresh_user::text||'@example.test';
   perform set_config('request.jwt.claim.sub',owner_a::text,true);
   perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_a)::text,true);
   response:=public.rr_company_activation_reserve(owner_a,fresh_mail);
   reservation:=(response->>'reservationId')::uuid; invitation:=(response->>'id')::uuid;
   insert into auth.users(id,email,role,raw_app_meta_data) values(fresh_user,fresh_mail,'authenticated',
     jsonb_build_object('rr_company_activation',jsonb_build_object('reservation_id',reservation,'owner_id',owner_a,
       'invite_id',response->>'originInviteId','nonce',response->>'nonce')));
   perform public.rr_company_activation_bind(reservation,fresh_user);
   perform public.rr_company_activation_issue(reservation,repeat('f',64));
   if case_name<>'mailbox_verified' then
     assert (public.rr_company_activation_claim(invitation,fresh_mail,repeat('f',64),attempt)->>'ok')::boolean=true;
   end if;
   if case_name='abort_retry' then
     assert public.rr_company_activation_abort(reservation,attempt);
     assert not public.rr_company_activation_abort(reservation,attempt);
     assert (public.rr_company_activation_claim(invitation,fresh_mail,repeat('f',64),attempt)->>'ok')::boolean=false;
     update rr_lease_private.company_admin_activations set issued_at=now()-interval '20 seconds' where id=reservation;
     perform public.rr_company_activation_reserve(owner_a,fresh_mail);
     perform public.rr_company_activation_bind(reservation,fresh_user);
     perform public.rr_company_activation_issue(reservation,repeat('a',64));
     continue;
   end if;
   update auth.users set email_confirmed_at=now(),last_sign_in_at=now() where id=fresh_user;
   insert into auth.sessions(id,user_id,created_at) values(fresh_session,fresh_user,now());
   if case_name in ('failed_recovery','active_recovery') then assert public.rr_company_activation_abort(reservation,attempt); end if;
   if case_name='active_recovery' then
     -- Reproduce a partial state from an interrupted older rollout. Both
     -- ordinary RLS and service-side membership paths must stay blocked.
     update rr_lease_private.company_admin_memberships set status='active',member_id=fresh_user,accepted_at=now() where id=invitation;
     assert not rr_lease_private.activation_scope_allows(owner_a,fresh_user);
     assert position('activation_scope_allows' in pg_get_functiondef('rr_lease_private.invoice_request_before_tracking(uuid,uuid)'::regprocedure))>0;
     begin perform public.rr_company_import_report(owner_a,fresh_user,null,null,null,null,null,null);
       raise exception 'partial membership imported data'; exception when insufficient_privilege then null; end;
   end if;
   if case_name='expired_recovery' then
     update rr_lease_private.company_admin_activations set claim_expires_at=now()-interval '1 second' where id=reservation;
   end if;
   if case_name='revoked' then assert public.rr_company_revoke_admin(owner_a,invitation); end if;
   if case_name='owner_banned' then update auth.users set banned_until=now()+interval '1 day' where id=owner_a; end if;
   if case_name='inviter_revoked' then
     update rr_lease_private.company_admin_memberships set created_by=manager where id=invitation;
     assert public.rr_company_revoke_admin(owner_a,manager_invitation);
   end if;
   perform set_config('request.jwt.claim.sub',fresh_user::text,true);
   perform set_config('request.jwt.claims',jsonb_build_object('sub',fresh_user,'session_id',fresh_session)::text,true);
   if case_name in ('failed_recovery','active_recovery','expired_recovery','mailbox_verified') then
     assert (select count(*) from public.rr_company_pending_admin_invites() where id=invitation)=1,case_name;
     assert (select count(*) from public.rr_company_my_offices())=0;
     assert public.rr_company_accept_admin(invitation)=owner_a,case_name;
     assert (select count(*) from public.rr_company_my_offices() where owner_id=owner_a)=1,case_name;
     assert (select a.state='complete' and a.session_id=fresh_session from rr_lease_private.company_admin_activations a where a.id=reservation);
   else
     assert (public.rr_company_activation_finalize(reservation,attempt,fresh_session)->>'ok')::boolean=false,case_name;
     assert (select status<>'active' from rr_lease_private.company_admin_memberships where id=invitation),case_name;
     assert public.rr_company_activation_abort(reservation,attempt);
     begin perform public.rr_company_accept_admin(invitation); raise exception 'revoked authority recovered';
     exception when insufficient_privilege then null; end;
     assert (select count(*) from public.rr_company_my_offices())=0;
     update auth.users set banned_until=null where id=owner_a;
   end if;
   perform set_config('request.jwt.claim.sub',owner_a::text,true);
   begin perform public.rr_company_activation_issue(reservation,repeat('c',64)); raise exception 'owner reset confirmed account';
   exception when insufficient_privilege then null; end;
 end loop;

 -- An expired reservation with no Auth user still uses its immutable origin
 -- when the worker eventually creates an account for the renewed invitation.
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 fresh_user:=gen_random_uuid(); fresh_mail:='late-create-'||fresh_user::text||'@example.test';
 response:=public.rr_company_activation_reserve(owner_a,fresh_mail);
 reservation:=(response->>'reservationId')::uuid; first_invitation:=(response->>'id')::uuid;
 update rr_lease_private.company_admin_memberships set expires_at=now()-interval '1 second' where id=first_invitation;
 response:=public.rr_company_activation_reserve(owner_a,fresh_mail);
 assert (response->>'id')::uuid<>first_invitation and (response->>'originInviteId')::uuid=first_invitation;
 insert into auth.users(id,email,role,raw_app_meta_data) values(fresh_user,fresh_mail,'authenticated',
   jsonb_build_object('rr_company_activation',jsonb_build_object('reservation_id',reservation,'owner_id',owner_a,
     'invite_id',response->>'originInviteId','nonce',response->>'nonce')));
 assert (public.rr_company_activation_bind(reservation,fresh_user)->>'userId')::uuid=fresh_user;
end;
$$;
rollback;
