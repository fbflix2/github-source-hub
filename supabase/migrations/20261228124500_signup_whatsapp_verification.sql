
-- Staged WhatsApp signup verification. Activation is explicit and separate from deployment.
-- Keep existing accounts grandfathered; only users created after enabled_at are gated.
CREATE SCHEMA IF NOT EXISTS signup_security;
REVOKE ALL ON SCHEMA signup_security FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA signup_security TO authenticated, anon, service_role;
CREATE TABLE IF NOT EXISTS signup_security.config (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 enabled_at timestamptz,
 enabled boolean NOT NULL DEFAULT false,
 CHECK(NOT enabled OR enabled_at IS NOT NULL)
);
INSERT INTO signup_security.config(id) VALUES(true) ON CONFLICT(id) DO NOTHING;
-- Only operator-owned, explicitly test-authorized accounts may be inserted here.
CREATE TABLE IF NOT EXISTS signup_security.pilot_users (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE signup_security.pilot_users ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS signup_security.verified (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 phone text NOT NULL UNIQUE CHECK(phone ~ '^[1-9][0-9]{7,14}$'),
 verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS signup_security.challenges (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 phone text NOT NULL CHECK(phone ~ '^[1-9][0-9]{7,14}$'),
 code_hash text NOT NULL CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 ip_hash text CHECK(ip_hash IS NULL OR ip_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed','used','expired'))
);
CREATE INDEX IF NOT EXISTS signup_challenges_user_time ON signup_security.challenges(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS signup_challenges_phone_time ON signup_security.challenges(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS signup_challenges_ip_time ON signup_security.challenges(ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS signup_challenges_time ON signup_security.challenges(created_at DESC);
ALTER TABLE signup_security.config ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_security.verified ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_security.challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA signup_security FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA signup_security FROM PUBLIC, anon, authenticated;

-- Brazilian numbers without a country code use +55. International numbers must use +.
CREATE OR REPLACE FUNCTION signup_security.normalize_phone(p_raw text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $fn$
DECLARE d text;
BEGIN
 IF p_raw IS NULL OR length(p_raw)>32 OR p_raw !~ '^[+0-9 ()-]+$' THEN RETURN NULL; END IF;
 d := regexp_replace(p_raw,'[^0-9]','','g');
 IF btrim(p_raw) LIKE '+%' THEN
   IF d !~ '^[1-9][0-9]{7,14}$' THEN RETURN NULL; END IF;
 ELSIF length(d) IN (10,11) THEN
   d := '55'||d;
 ELSIF d !~ '^55[0-9]{10,11}$' THEN RETURN NULL;
 END IF;
 IF d LIKE '55%' AND d !~ '^55[1-9][0-9]([2-5][0-9]{7}|9[0-9]{8})$' THEN RETURN NULL; END IF;
 RETURN d;
END;
$fn$;
REVOKE ALL ON FUNCTION signup_security.normalize_phone(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION signup_security.allowed(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
 SELECT EXISTS (
 SELECT 1 FROM auth.users u CROSS JOIN signup_security.config c
 WHERE u.id=p_user AND c.id
 AND (((NOT c.enabled OR u.created_at < c.enabled_at)
      AND NOT EXISTS(SELECT 1 FROM signup_security.pilot_users t WHERE t.user_id=u.id))
   OR EXISTS(SELECT 1 FROM public.user_roles r WHERE r.user_id=u.id AND r.role::text IN ('admin','moderator'))
   OR EXISTS(SELECT 1 FROM signup_security.verified v WHERE v.user_id=u.id))
 )
$fn$;
REVOKE ALL ON FUNCTION signup_security.allowed(uuid) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION signup_security.current_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT auth.uid() IS NULL OR signup_security.allowed(auth.uid())
$fn$;
REVOKE ALL ON FUNCTION signup_security.current_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_security.current_allowed() TO authenticated, anon, service_role;
-- Protect Realtime and direct Data API table access, even if another policy is permissive.
DO $fn$
DECLARE t record;
BEGIN
 FOR t IN SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN('r','p') AND c.relrowsecurity
 LOOP
   EXECUTE format('DROP POLICY IF EXISTS signup_whatsapp_gate ON public.%I',t.relname);
   EXECUTE format('CREATE POLICY signup_whatsapp_gate ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT signup_security.current_allowed())) WITH CHECK ((SELECT signup_security.current_allowed()))',t.relname);
 END LOOP;
 IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS signup_whatsapp_gate ON storage.objects';
    EXECUTE 'CREATE POLICY signup_whatsapp_gate ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT signup_security.current_allowed())) WITH CHECK ((SELECT signup_security.current_allowed()))';
 END IF;
END;
$fn$;

-- PostgREST pre-request also protects SECURITY DEFINER RPCs. Do not overwrite an existing hook.
CREATE OR REPLACE FUNCTION signup_security.enforce_rest() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT signup_security.allowed(auth.uid()) THEN
   RAISE EXCEPTION 'Confirme seu WhatsApp antes de continuar.' USING ERRCODE='42501';
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION signup_security.enforce_rest() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_security.enforce_rest() TO authenticated, anon, service_role;
DO $fn$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_db_role_setting s, unnest(s.setconfig) x(setting)
    WHERE s.setrole=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='authenticator')
    AND x.setting LIKE 'pgrst.db_pre_request=%' AND x.setting!='pgrst.db_pre_request=signup_security.enforce_rest')
 THEN RAISE EXCEPTION 'Existing PostgREST pre-request hook must be integrated rather than replaced'; END IF;
END;
$fn$;
ALTER ROLE authenticator SET pgrst.db_pre_request TO 'signup_security.enforce_rest';
NOTIFY pgrst, 'reload config';

-- Defense in depth for service-role Edge Functions creating financial records.
CREATE OR REPLACE FUNCTION signup_security.guard_commercial_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE uid uuid;
BEGIN
 uid := (to_jsonb(NEW)->>TG_ARGV[0])::uuid;
 IF uid IS NOT NULL AND NOT signup_security.allowed(uid) THEN
   RAISE EXCEPTION 'Confirme seu WhatsApp antes de continuar.' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION signup_security.guard_commercial_write() FROM PUBLIC;
DROP TRIGGER IF EXISTS signup_whatsapp_orders ON public.orders;
CREATE TRIGGER signup_whatsapp_orders BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('user_id');
DROP TRIGGER IF EXISTS signup_whatsapp_payments ON public.payments;
CREATE TRIGGER signup_whatsapp_payments BEFORE INSERT ON public.payments FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('user_id');
DROP TRIGGER IF EXISTS signup_whatsapp_wallet ON public.wallet_transactions;
CREATE TRIGGER signup_whatsapp_wallet BEFORE INSERT ON public.wallet_transactions FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('user_id');
DROP TRIGGER IF EXISTS signup_whatsapp_resellers ON public.resellers;
CREATE TRIGGER signup_whatsapp_resellers BEFORE INSERT ON public.resellers FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('user_id');
DROP TRIGGER IF EXISTS signup_whatsapp_subscriptions ON public.subscriptions;
CREATE TRIGGER signup_whatsapp_subscriptions BEFORE INSERT ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('user_id');
DROP TRIGGER IF EXISTS signup_whatsapp_listings ON public.ss_listings;
CREATE TRIGGER signup_whatsapp_listings BEFORE INSERT ON public.ss_listings FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('seller_id');
DROP TRIGGER IF EXISTS signup_whatsapp_transactions ON public.ss_transactions;
CREATE TRIGGER signup_whatsapp_transactions BEFORE INSERT ON public.ss_transactions FOR EACH ROW EXECUTE FUNCTION signup_security.guard_commercial_write('buyer_id');

-- Prevent replacing a verified number using the profile form or direct API.
-- Existing clients keep their current phone behavior.
CREATE OR REPLACE FUNCTION signup_security.guard_verified_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE verified_phone text;
BEGIN
 SELECT phone INTO verified_phone FROM signup_security.verified WHERE user_id=NEW.user_id;
 IF EXISTS(SELECT 1 FROM signup_security.verified v WHERE v.phone=signup_security.normalize_phone(NEW.phone) AND v.user_id<>NEW.user_id) THEN
   RAISE EXCEPTION 'Este WhatsApp já está confirmado em outra conta.' USING ERRCODE='23505';
 END IF;
 IF verified_phone IS NOT NULL AND signup_security.normalize_phone(NEW.phone) IS DISTINCT FROM verified_phone THEN
   RAISE EXCEPTION 'WhatsApp confirmado: fale com o suporte para alterar o número.' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION signup_security.guard_verified_phone() FROM PUBLIC;
DROP TRIGGER IF EXISTS signup_whatsapp_profile_phone ON public.profiles;
CREATE TRIGGER signup_whatsapp_profile_phone BEFORE INSERT OR UPDATE OF phone ON public.profiles
FOR EACH ROW EXECUTE FUNCTION signup_security.guard_verified_phone();

-- Service-only RPCs used by the authenticated Edge Function; never allow caller-specified user id from client.
CREATE OR REPLACE FUNCTION public.signup_whatsapp_status(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT jsonb_build_object('allowed',signup_security.allowed(p_user),'required',NOT signup_security.allowed(p_user))
$fn$;
REVOKE ALL ON FUNCTION public.signup_whatsapp_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_whatsapp_status(uuid) TO service_role;

CREATE OR REPLACE FUNCTION signup_security.phone_available(p_user uuid,p_phone text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT NOT EXISTS(SELECT 1 FROM signup_security.verified v WHERE v.phone=p_phone AND v.user_id<>p_user)
 AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id<>p_user AND signup_security.normalize_phone(p.phone)=p_phone)
$fn$;
REVOKE ALL ON FUNCTION signup_security.phone_available(uuid,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.signup_whatsapp_begin(p_user uuid,p_id uuid,p_phone text,p_hash text,p_ip_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE n timestamptz := clock_timestamp();
BEGIN
 IF signup_security.allowed(p_user) THEN RETURN jsonb_build_object('status','allowed'); END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user AND (banned_until IS NULL OR banned_until<n)) THEN
   RETURN jsonb_build_object('status','unavailable');
 END IF;
 IF signup_security.normalize_phone('+'||p_phone) IS DISTINCT FROM p_phone OR p_hash !~ '^[a-f0-9]{64}$' THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 -- A short global transaction lock serializes rate decisions, including across parallel accounts.
 PERFORM pg_advisory_xact_lock(hashtextextended('signup-whatsapp-rate',0));
 DELETE FROM signup_security.challenges WHERE created_at<n-interval '7 days';
 IF NOT signup_security.phone_available(p_user,p_phone) THEN RETURN jsonb_build_object('status','unavailable'); END IF;
 IF EXISTS(SELECT 1 FROM signup_security.challenges WHERE (user_id=p_user OR phone=p_phone) AND created_at>n-interval '60 seconds')
    OR (SELECT count(*) FROM signup_security.challenges WHERE (user_id=p_user OR phone=p_phone) AND created_at>n-interval '1 hour')>=3
    OR (SELECT count(*) FROM signup_security.challenges WHERE (user_id=p_user OR phone=p_phone) AND created_at>n-interval '24 hours')>=5
    OR (p_ip_hash IS NOT NULL AND (SELECT count(*) FROM signup_security.challenges WHERE ip_hash=p_ip_hash AND created_at>n-interval '1 hour')>=10)
    OR (SELECT count(*) FROM signup_security.challenges WHERE created_at>n-interval '15 minutes')>=100
 THEN RETURN jsonb_build_object('status','rate_limited'); END IF;
 UPDATE signup_security.challenges SET state='expired' WHERE user_id=p_user AND state IN('pending','sent');
 INSERT INTO signup_security.challenges(id,user_id,phone,code_hash,ip_hash,expires_at)
 VALUES(p_id,p_user,p_phone,p_hash,p_ip_hash,n+interval '10 minutes');
 RETURN jsonb_build_object('status','created');
END;
$fn$;
REVOKE ALL ON FUNCTION public.signup_whatsapp_begin(uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_whatsapp_begin(uuid,uuid,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.signup_whatsapp_delivery(p_user uuid,p_id uuid,p_sent boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 UPDATE signup_security.challenges SET state=CASE WHEN p_sent THEN 'sent' ELSE 'failed' END
 WHERE id=p_id AND user_id=p_user AND state='pending' AND expires_at>clock_timestamp();
 RETURN FOUND;
END;
$fn$;
REVOKE ALL ON FUNCTION public.signup_whatsapp_delivery(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.signup_whatsapp_delivery(uuid,uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.signup_whatsapp_confirm(p_user uuid,p_id uuid,p_phone text,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE c signup_security.challenges%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('signup-whatsapp-rate',0));
 IF signup_security.allowed(p_user) THEN RETURN jsonb_build_object('status','allowed'); END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user AND (banned_until IS NULL OR banned_until<clock_timestamp())) THEN RETURN jsonb_build_object('status','invalid'); END IF;
 SELECT * INTO c FROM signup_security.challenges WHERE id=p_id AND user_id=p_user FOR UPDATE;
 IF NOT FOUND OR c.state<>'sent' OR c.expires_at<=clock_timestamp() OR c.attempts>=5 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 IF c.phone IS DISTINCT FROM p_phone OR c.code_hash IS DISTINCT FROM p_hash THEN
   UPDATE signup_security.challenges SET attempts=attempts+1,state=CASE WHEN attempts+1>=5 THEN 'expired' ELSE state END WHERE id=c.id;
   RETURN jsonb_build_object('status','invalid');
 END IF;
 IF NOT signup_security.phone_available(p_user,p_phone) THEN
   UPDATE signup_security.challenges SET state='expired' WHERE id=c.id;
   RETURN jsonb_build_object('status','unavailable');
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=p_user) THEN
   RETURN jsonb_build_object('status','unavailable');
 END IF;
 INSERT INTO signup_security.verified(user_id,phone) VALUES(p_user,p_phone);
 UPDATE public.profiles SET phone=CASE WHEN p_phone LIKE '55%' THEN substr(p_phone,3) ELSE '+'||p_phone END,
 first_login_at=coalesce(first_login_at,clock_timestamp()) WHERE user_id=p_user;
 UPDATE signup_security.challenges SET state='used' WHERE id=c.id;
 RETURN jsonb_build_object('status','verified');
END;
$fn$;
REVOKE ALL ON FUNCTION public.signup_whatsapp_confirm(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.signup_whatsapp_confirm(uuid,uuid,text,text) TO service_role;

-- Redact OTP from CRM ingestion/imports. Do not use ordinary CRM send-text logging for codes.
CREATE OR REPLACE FUNCTION signup_security.redact_crm_otp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF coalesce(NEW.body,'') LIKE '%FBFLIX | Confirmação de cadastro%' OR coalesce(NEW.raw::text,'') LIKE '%FBFLIX | Confirmação de cadastro%' THEN
   NEW.body := '[Código de confirmação enviado — conteúdo protegido]';
   NEW.raw := '{}'::jsonb;
 END IF;
 RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION signup_security.redact_crm_otp() FROM PUBLIC;
DROP TRIGGER IF EXISTS signup_whatsapp_redact_crm ON public.whatsapp_messages;
CREATE TRIGGER signup_whatsapp_redact_crm BEFORE INSERT OR UPDATE OF body,raw ON public.whatsapp_messages
FOR EACH ROW EXECUTE FUNCTION signup_security.redact_crm_otp();

NOTIFY pgrst,'reload schema';
-- After controlled test with an authorized number and frontend deployment, explicitly set enabled_at:
-- UPDATE signup_security.config SET enabled_at=coalesce(enabled_at,clock_timestamp()),enabled=true WHERE id;
-- Emergency rollback: UPDATE signup_security.config SET enabled=false WHERE id;
