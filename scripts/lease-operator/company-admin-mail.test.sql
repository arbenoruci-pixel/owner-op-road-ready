-- Disposable test schema, never real mail or mailbox credentials.
begin;
insert into auth.users (id,email,email_confirmed_at) values
 ('40000000-0000-4000-8000-000000000001','sender@office.example.invalid',now()),
 ('40000000-0000-4000-8000-000000000002','admin@office.example.invalid',now());

insert into rr_lease_private.company_admin_memberships(id,owner_id,created_by,email)
values('40000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','admin@office.example.invalid');

insert into rr_lease_private.operator_mail_sender(singleton,sender_email,pilot_email,subject_id,grant_id)
values(true,'sender@office.example.invalid','pilot@office.example.invalid','fixture',vault.create_secret('synthetic'))
on conflict(singleton) do update set sender_email=excluded.sender_email,pilot_email=excluded.pilot_email,subject_id=excluded.subject_id,grant_id=excluded.grant_id;

do $$
declare
  addr text:='admin@office.example.invalid'; owner_id uuid:='40000000-0000-4000-8000-000000000001';
  invite_id uuid:='40000000-0000-4000-8000-000000000003'; member_id uuid:='40000000-0000-4000-8000-000000000002';
begin
  assert public.rr_lease_email_login_allowed(upper(addr));
  assert public.rr_operator_mail_token(addr)->>'subject'='fixture';
  assert public.rr_company_admin_invite_mail_grant(owner_id,addr,invite_id)->>'sender'='sender@office.example.invalid';
  assert public.rr_company_admin_invite_mail_grant(member_id,addr,invite_id) is null;
  assert not has_function_privilege('authenticated','public.rr_company_admin_invite_mail_grant(uuid,text,uuid)','EXECUTE');
  update rr_lease_private.company_admin_memberships set expires_at=now()-interval '1 day' where id=invite_id;
  assert not public.rr_lease_email_login_allowed(addr);
  update rr_lease_private.company_admin_memberships set status='active',accepted_at=now(),member_id='40000000-0000-4000-8000-000000000002' where id=invite_id;
  assert public.rr_lease_email_login_allowed(addr);
  assert public.rr_operator_mail_token(addr)->>'subject'='fixture';
  update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by='40000000-0000-4000-8000-000000000001' where id=invite_id;
  assert not public.rr_lease_email_login_allowed(addr);
  assert public.rr_operator_mail_token(addr) is null;
end $$;
rollback;
