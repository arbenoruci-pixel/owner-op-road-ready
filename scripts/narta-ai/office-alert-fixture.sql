-- Synthetic mailbox lease shapes for internal office notification contracts.
create table rr_dispatch_private.broker_watch_authorization(owner_id uuid primary key,mailbox text);
create table rr_dispatch_private.test_leases(lease uuid primary key,owner_id uuid,until_at timestamptz);
insert into rr_dispatch_private.broker_watch_authorization values('00000000-0000-4000-8000-000000000001','nartaexpress@hotmail.com');
create function rr_dispatch_private.broker_watch_owner() returns uuid language sql stable as $$select owner_id from rr_dispatch_private.broker_watch_authorization where mailbox='nartaexpress@hotmail.com' limit 1$$;
create function rr_dispatch_private.rate_mail_lease(p_lease uuid) returns uuid language sql stable as $$select owner_id from rr_dispatch_private.test_leases where lease=p_lease and until_at>clock_timestamp() and owner_id=rr_dispatch_private.broker_watch_owner()$$;
