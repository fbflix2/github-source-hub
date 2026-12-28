-- Stop the profiles <-> subscriptions policy recursion without widening access.
CREATE OR REPLACE FUNCTION asset_security.current_profile_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.user_id = (SELECT auth.uid())
      AND p.status = 'active'
  );
$function$;
ALTER FUNCTION asset_security.current_profile_active() OWNER TO postgres;
REVOKE ALL ON FUNCTION asset_security.current_profile_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION asset_security.current_profile_active() TO authenticated;
ALTER POLICY asset_subscription_read ON public.subscriptions
  USING (public.is_staff((SELECT auth.uid())) OR (SELECT asset_security.current_profile_active()));
