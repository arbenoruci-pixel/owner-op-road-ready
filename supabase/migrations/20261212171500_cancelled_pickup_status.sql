-- Read-only status for a cancelled assignment owned by the authenticated caller.
-- A stale mobile pickup view must not mistake its cancellation for revoked
-- workspace membership. This branch cannot send mail or reveal old recipients,
-- original documents, or receipts. All other access checks stay unchanged.
CREATE OR REPLACE FUNCTION public.rr_pickup_mail_status(p_load_id uuid, p_stop_key text)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.rr_lease_loads l
    JOIN public.rr_lease_operators op ON op.id=l.operator_id
    JOIN auth.users u ON u.id=auth.uid() AND u.email_confirmed_at IS NOT NULL
      AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous,false)
      AND (u.banned_until IS NULL OR u.banned_until<=now())
    WHERE l.id=p_load_id AND l.load_type='FREIGHT'
      AND l.status='cancelled' AND l.cancelled_at IS NOT NULL
      AND op.company_archived_at IS NULL
      AND (op.carrier_user_id=auth.uid() OR (op.workspace_kind='leased' AND op.driver_user_id=auth.uid()))
      AND NOT EXISTS (SELECT 1 FROM rr_lease_private.ratecon_test_loads t WHERE t.load_id=l.id)
      AND EXISTS (SELECT 1 FROM rr_lease_private.route_stops(l) s
        WHERE s->>'key'=p_stop_key AND s->>'kind'='pickup')
  ) THEN jsonb_build_object('status','unavailable','reason','This load was cancelled.',
      'parts',1,'part',1,'offset',0,'sentParts',0,'count',0,'documentIds','[]'::jsonb)
  ELSE rr_lease_private.pickup_mail_state(auth.uid(),p_load_id,p_stop_key)
  END
$function$;
