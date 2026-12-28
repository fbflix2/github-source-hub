-- Staff MFA, staged OFF until staff enrollment flow is published and all
-- affected Edge functions have been deployed. Does not alter customer MFA.
CREATE SCHEMA IF NOT EXISTS staff_security;
REVOKE ALL ON SCHEMA staff_security FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA staff_security TO authenticated, service_role;
CREATE TABLE IF NOT EXISTS staff_security.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enforced boolean NOT NULL DEFAULT false
);
ALTER TABLE staff_security.settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_security.settings FROM PUBLIC, anon, authenticated;
INSERT INTO staff_security.settings(singleton,enforced) VALUES(true,false) ON CONFLICT DO NOTHING;

-- Only service-side callers may inspect another user's requirement.
CREATE OR REPLACE FUNCTION public.staff_mfa_required(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT COALESCE((SELECT enforced FROM staff_security.settings WHERE singleton),true)
    AND EXISTS(SELECT 1 FROM public.user_roles r WHERE r.user_id=p_user AND r.role IN ('admin','moderator'))
$fn$;
REVOKE ALL ON FUNCTION public.staff_mfa_required(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_mfa_required(uuid) TO service_role;

CREATE OR REPLACE FUNCTION staff_security.current_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT auth.uid() IS NULL OR COALESCE(auth.jwt()->>'aal','')='aal2'
   OR NOT public.staff_mfa_required(auth.uid())
$fn$;
REVOKE ALL ON FUNCTION staff_security.current_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_security.current_allowed() TO authenticated, service_role;

-- Restrictive is ANDed with existing permissive policies, including OTP and
-- ownership checks; service role keeps its existing administrative bypass.
DO $fn$
DECLARE t record;
BEGIN
 FOR t IN SELECT n.nspname AS schema_name,c.relname
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE (n.nspname='public' OR (n.nspname='storage' AND c.relname='objects'))
     AND c.relkind IN ('r','p') AND c.relrowsecurity
 LOOP
   EXECUTE format('CREATE POLICY staff_mfa_gate ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT staff_security.current_allowed())) WITH CHECK ((SELECT staff_security.current_allowed()))', t.schema_name,t.relname);
 END LOOP;
END;
$fn$;
-- Preserve the existing WhatsApp pre-request hook; cover definer RPCs too.
-- Allow only role discovery so AAL1 staff can reach Auth MFA enrollment;
-- factor enrollment and challenge use Auth API, not PostgREST.
CREATE OR REPLACE FUNCTION signup_security.enforce_rest() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT signup_security.allowed(auth.uid()) THEN
   RAISE EXCEPTION 'Confirme seu WhatsApp antes de continuar.' USING ERRCODE='42501';
 END IF;
 IF NOT staff_security.current_allowed()
   AND COALESCE(current_setting('request.path',true),'') <> '/rpc/has_role' THEN
   RAISE EXCEPTION 'Confirme a autenticação de dois fatores no painel da equipe.' USING ERRCODE='42501';
 END IF;
END;
$fn$;
NOTIFY pgrst,'reload schema';
