-- All identities, emails and workspaces below are synthetic.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('aa000000-0000-4000-8000-000000000001','owner@example.test',now()),
 ('aa000000-0000-4000-8000-000000000002','admin@example.test',now()),
 ('aa000000-0000-4000-8000-000000000003','unconfirmed@example.test',null),
 ('aa000000-0000-4000-8000-000000000004','outside@example.test',now()),
 ('aa000000-0000-4000-8000-000000000005','next@example.test',now()),
 ('aa000000-0000-4000-8000-000000000006','other.owner@example.test',now());
insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,company_name,driver_name) values
 ('bb000000-0000-4000-8000-000000000001','aa000000-0000-4000-8000-000000000001','carrier',10000,'Test fleet A','Owner A'),
 ('bb000000-0000-4000-8000-000000000002','aa000000-0000-4000-8000-000000000001','leased',9200,'Test driver A','Driver A'),
 ('bb000000-0000-4000-8000-000000000003','aa000000-0000-4000-8000-000000000006','carrier',10000,'Test fleet B','Owner B');
set local role authenticated;
do $$
declare owner_a constant uuid:='aa000000-0000-4000-8000-000000000001'; admin_a constant uuid:='aa000000-0000-4000-8000-000000000002';
 owner_b constant uuid:='aa000000-0000-4000-8000-000000000006'; outsider constant uuid:='aa000000-0000-4000-8000-000000000004';
 admin_b constant uuid:='aa000000-0000-4000-8000-000000000005'; unconfirmed constant uuid:='aa000000-0000-4000-8000-000000000003';
 first_invite uuid; unverified uuid; next_invite uuid; cross_invite uuid;
begin
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 assert (select count(*) from public.rr_company_my_offices() where role='owner')=1;
 first_invite:=public.rr_company_invite_admin(owner_a,'  ADMIN@example.test ');
 assert first_invite=public.rr_company_invite_admin(owner_a,'admin@example.test');
 unverified:=public.rr_company_invite_admin(owner_a,'unconfirmed@example.test');
 begin perform public.rr_company_invite_admin(owner_a,'owner@example.test'); raise exception 'self invite accepted'; exception when invalid_parameter_value then null;end;

 perform set_config('request.jwt.claim.sub',outsider::text,true);
 assert (select count(*) from public.rr_company_team(owner_a))=0;
 begin perform public.rr_company_accept_admin(first_invite);raise exception 'wrong recipient accepted'; exception when insufficient_privilege then null;end;
 begin perform public.rr_company_invite_admin(owner_a,'outsider@example.test');raise exception 'outsider invited'; exception when insufficient_privilege then null;end;

 perform set_config('request.jwt.claim.sub',unconfirmed::text,true);
 assert (select count(*) from public.rr_company_pending_admin_invites())=0;
 begin perform public.rr_company_accept_admin(unverified);raise exception 'unconfirmed accepted'; exception when insufficient_privilege then null;end;

 perform set_config('request.jwt.claim.sub',admin_a::text,true);
 assert (select count(*) from public.rr_company_pending_admin_invites())=1;
 assert (select count(*) from public.rr_company_office_operators())=0;
 assert public.rr_company_accept_admin(first_invite)=owner_a;
 assert public.rr_company_accept_admin(first_invite)=owner_a;
 assert (select count(*) from public.rr_company_my_offices() where owner_id=owner_a and role='admin')=1;
 assert (select count(*) from public.rr_company_office_operators())=2;
 assert (select count(*) from public.rr_company_team(owner_b))=0;
 begin perform public.rr_company_invite_admin(owner_b,'next@example.test');raise exception 'cross-fleet invite'; exception when insufficient_privilege then null;end;
 next_invite:=public.rr_company_invite_admin(owner_a,'next@example.test');

 perform set_config('request.jwt.claim.sub',owner_b::text,true);
 cross_invite:=public.rr_company_invite_admin(owner_b,'admin@example.test');
 begin perform public.rr_company_revoke_admin(owner_b,first_invite);raise exception 'cross-fleet revocation'; exception when invalid_parameter_value then null;end;
 perform set_config('request.jwt.claim.sub',admin_a::text,true);
 begin perform public.rr_company_accept_admin(cross_invite);raise exception 'second company accepted'; exception when invalid_parameter_value then null;end;

 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 assert public.rr_company_revoke_admin(owner_a,first_invite);
 assert public.rr_company_revoke_admin(owner_a,first_invite);
 assert (select count(*) from public.rr_company_team(owner_a) where id=next_invite and status='revoked')=1;
 perform set_config('request.jwt.claim.sub',admin_b::text,true);
 begin perform public.rr_company_accept_admin(next_invite);raise exception 'revoked sender invite accepted'; exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',admin_a::text,true);
 assert (select count(*) from public.rr_company_office_operators())=0;
 begin perform public.rr_company_accept_admin(first_invite);raise exception 'revoked reaccept'; exception when insufficient_privilege then null;end;
 begin perform public.rr_company_invite_admin(owner_a,'next@example.test');raise exception 'revoked manager invited';exception when insufficient_privilege then null;end;
end;
$$;
reset role;
update rr_lease_private.company_admin_memberships set expires_at=now()-interval '1 minute' where email='unconfirmed@example.test';
update auth.users set email_confirmed_at=now() where email='unconfirmed@example.test';
set local role authenticated;
do $$
declare owner_a constant uuid:='aa000000-0000-4000-8000-000000000001'; expired_id uuid; fresh_id uuid;
begin
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 select id into strict expired_id from public.rr_company_team(owner_a) where status='expired';
 perform set_config('request.jwt.claim.sub','aa000000-0000-4000-8000-000000000003',true);
 begin perform public.rr_company_accept_admin(expired_id);raise exception 'expired invite accepted'; exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',owner_a::text,true);
 fresh_id:=public.rr_company_invite_admin(owner_a,'unconfirmed@example.test');
 assert fresh_id<>expired_id;
end;
$$;
rollback;
