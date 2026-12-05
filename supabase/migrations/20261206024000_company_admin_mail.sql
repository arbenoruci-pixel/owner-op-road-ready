begin;
set local lock_timeout='4s';

create function rr_lease_private.company_admin_email_allowed(p_email text,p_owner uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from rr_lease_private.company_admin_memberships m
    left join auth.users member on member.id=m.member_id
    where (p_owner is null or m.owner_id=p_owner) and (
      (m.status='pending' and m.expires_at>now() and m.email=lower(btrim(p_email)))
      or (m.status='active' and member.email_confirmed_at is not null
          and lower(member.email)=lower(btrim(p_email)) and not coalesce((to_jsonb(member)->>'is_anonymous')::boolean,false))
    ));
$$;
revoke all on function rr_lease_private.company_admin_email_allowed(text,uuid) from public,anon,authenticated,service_role;

create or replace function public.rr_lease_email_login_allowed(p_email text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from rr_lease_private.operator_invites i join public.rr_lease_operators o on o.id=i.operator_id
      where o.workspace_kind='leased' and i.email=lower(btrim(p_email)) and o.driver_user_id is null
    union all
    select 1 from auth.users u join public.rr_lease_operators o on u.id in(o.driver_user_id,o.carrier_user_id)
      where lower(u.email)=lower(btrim(p_email)) and u.email_confirmed_at is not null
        and coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)=false
  ) or rr_lease_private.company_admin_email_allowed(p_email,null)
$$;

create or replace function public.rr_operator_mail_token(p_email text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'refresh', v.decrypted_secret, 'subject', s.subject_id,
    'revision', s.revision, 'sender', s.sender_email
  )
  from rr_lease_private.operator_mail_sender s
  join vault.decrypted_secrets v on v.id = s.grant_id
  where s.singleton and (
    s.pilot_email = lower(btrim(p_email))
    or (
      public.rr_lease_email_login_allowed(p_email)
      and (
        lower(s.sender_email) = lower(btrim(p_email))
        or exists (
          select 1 from auth.users sender where lower(sender.email)=lower(s.sender_email) and sender.email_confirmed_at is not null
          and rr_lease_private.company_admin_email_allowed(p_email,sender.id)
        )
        or exists (
          select 1
          from public.rr_lease_operators o
          join auth.users carrier on carrier.id = o.carrier_user_id
          join auth.users driver on driver.id = o.driver_user_id
          join rr_lease_private.operator_invites invite on invite.operator_id = o.id
          join rr_lease_private.driver_login_pilot enabled
            on enabled.operator_id = o.id and enabled.user_id = driver.id
          where o.workspace_kind = 'leased'
            and lower(carrier.email) = lower(s.sender_email)
            and carrier.email_confirmed_at is not null
            and lower(driver.email) = invite.email
            and invite.email = lower(btrim(p_email))
        )
      )
    )
  );
$$;

-- Only the mail worker may use this credential, and only on a live invitation
-- from the owner of the connected sender. The worker verifies the mailbox too.
create function public.rr_company_admin_invite_mail_grant(p_owner uuid,p_email text,p_invite uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('refresh',v.decrypted_secret,'subject',s.subject_id,'revision',s.revision,'sender',s.sender_email)
  from rr_lease_private.company_admin_memberships m
  join auth.users owner on owner.id=m.owner_id and owner.email_confirmed_at is not null
  join rr_lease_private.operator_mail_sender s on s.singleton and lower(s.sender_email)=lower(owner.email)
  join vault.decrypted_secrets v on v.id=s.grant_id
  where m.id=p_invite and m.owner_id=p_owner and m.email=lower(btrim(p_email))
    and m.status='pending' and m.expires_at>now();
$$;
revoke all on function public.rr_company_admin_invite_mail_grant(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.rr_company_admin_invite_mail_grant(uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
