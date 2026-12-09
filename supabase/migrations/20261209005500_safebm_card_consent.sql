CREATE TABLE IF NOT EXISTS public.safebm_card_authorizations (
 vault_id uuid PRIMARY KEY REFERENCES public.safe_bm_vaults(id) ON DELETE CASCADE,
 user_id uuid NOT NULL,
 stripe_customer_id text NOT NULL,
 monthly_price numeric NOT NULL CHECK(monthly_price=39.90),
 terms_version text NOT NULL,
 authorized_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz
);
ALTER TABLE public.safebm_card_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_card_authorizations FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.safebm_card_authorization_status() RETURNS TABLE(vault_id uuid,authorized boolean,can_authorize boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT v.id,coalesce(a.revoked_at IS NULL AND a.authorized_at IS NOT NULL AND a.stripe_customer_id=p.stripe_customer_id AND a.monthly_price=39.90,false),
 coalesce(v.status='active' AND v.auto_renew IS TRUE AND v.subscription_price=39.90 AND p.card_payment_enabled IS TRUE AND p.stripe_customer_id IS NOT NULL AND v.bm_link IS DISTINCT FROM 'https://business.facebook.com' AND v.bm_link IS NOT NULL,false)
 FROM public.safe_bm_vaults v JOIN public.profiles p ON p.user_id=v.user_id
 LEFT JOIN public.safebm_card_authorizations a ON a.vault_id=v.id AND a.user_id=v.user_id WHERE v.user_id=auth.uid();
$$;
CREATE OR REPLACE FUNCTION public.safebm_set_card_authorization(p_vault uuid,p_authorize boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); v public.safe_bm_vaults%ROWTYPE; p public.profiles%ROWTYPE;
BEGIN
 IF u IS NULL OR p_authorize IS NULL THEN RAISE EXCEPTION 'Solicitação inválida'; END IF;
 SELECT * INTO v FROM public.safe_bm_vaults WHERE id=p_vault AND user_id=u FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Assinatura não encontrada'; END IF;
 IF NOT p_authorize THEN UPDATE public.safebm_card_authorizations SET revoked_at=now() WHERE vault_id=v.id AND user_id=u AND revoked_at IS NULL; RETURN false; END IF;
 SELECT * INTO p FROM public.profiles WHERE user_id=u;
 IF NOT FOUND OR p.card_payment_enabled IS NOT TRUE OR p.stripe_customer_id IS NULL OR v.status IS DISTINCT FROM 'active' OR v.auto_renew IS NOT TRUE OR v.subscription_price IS DISTINCT FROM 39.90::numeric OR v.bm_link IS NULL OR v.bm_link='https://business.facebook.com' THEN RAISE EXCEPTION 'Cartão ou assinatura ainda não habilitado'; END IF;
 INSERT INTO public.safebm_card_authorizations(vault_id,user_id,stripe_customer_id,monthly_price,terms_version) VALUES(v.id,u,p.stripe_customer_id,39.90,'2026-12-08-v1')
 ON CONFLICT(vault_id) DO UPDATE SET user_id=excluded.user_id,stripe_customer_id=excluded.stripe_customer_id,monthly_price=excluded.monthly_price,terms_version=excluded.terms_version,authorized_at=now(),revoked_at=NULL;
 RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.safebm_card_authorization_status() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.safebm_set_card_authorization(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.safebm_card_authorization_status() TO authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_set_card_authorization(uuid,boolean) TO authenticated;
DO $guard$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_claim_card(uuid,timestamptz)'::regprocedure) INTO s;
IF position('public.safebm_card_authorizations' in s)=0 THEN
s:=replace(s,'v.status NOT IN (''active'',''suspended'')','v.status IS DISTINCT FROM ''active'' OR v.auto_renew IS DISTINCT FROM true OR v.next_billing_at IS NULL OR v.bm_link IS NULL OR v.bm_link=''https://business.facebook.com''');
s:=replace(s,'v.subscription_price<>39.90','v.subscription_price IS DISTINCT FROM 39.90::numeric');
s:=replace(s,'INSERT INTO public.safebm_card_cycles','IF NOT EXISTS (SELECT 1 FROM public.safebm_card_authorizations a JOIN public.profiles p ON p.user_id=a.user_id AND p.stripe_customer_id=a.stripe_customer_id WHERE a.vault_id=v.id AND a.user_id=v.user_id AND a.revoked_at IS NULL AND a.monthly_price=v.subscription_price AND a.terms_version=''2026-12-08-v1'') THEN RETURN false; END IF; INSERT INTO public.safebm_card_cycles');
IF position('public.safebm_card_authorizations' in s)=0 THEN RAISE EXCEPTION 'Card authorization guard mismatch'; END IF;
EXECUTE s; END IF; END $guard$;