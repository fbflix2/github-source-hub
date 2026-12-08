CREATE TABLE IF NOT EXISTS public.safebm_card_cycles (
 vault_id uuid NOT NULL REFERENCES public.safe_bm_vaults(id), due_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','paid','review')),
 payment_intent text UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(vault_id,due_at)
);
ALTER TABLE public.safebm_card_cycles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_card_cycles FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.safebm_card_cycles TO service_role;
CREATE OR REPLACE FUNCTION public.safebm_claim_card(p_vault uuid,p_due timestamptz) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v public.safe_bm_vaults%ROWTYPE; BEGIN
SELECT * INTO v FROM public.safe_bm_vaults WHERE id=p_vault FOR UPDATE;
IF NOT FOUND OR v.next_billing_at IS DISTINCT FROM p_due OR v.next_billing_at>now() OR NOT v.auto_renew OR v.status NOT IN ('active','suspended') OR v.billing_status='renewing' OR v.subscription_price<>39.90 OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND (status='paid' OR (status='pending' AND order_id IS NOT NULL))) OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=v.user_id AND card_payment_enabled IS TRUE AND stripe_customer_id IS NOT NULL AND coalesce(balance,0)<v.subscription_price) THEN RETURN false; END IF;
INSERT INTO public.safebm_card_cycles(vault_id,due_at) VALUES(p_vault,p_due) ON CONFLICT DO NOTHING;
RETURN FOUND; END; $$;
CREATE OR REPLACE FUNCTION public.safebm_finish_card(p_vault uuid,p_due timestamptz,p_intent text) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v public.safe_bm_vaults%ROWTYPE; BEGIN
SELECT * INTO v FROM public.safe_bm_vaults WHERE id=p_vault FOR UPDATE;
IF NOT FOUND OR v.next_billing_at IS DISTINCT FROM p_due OR v.billing_status='renewing' OR p_intent IS NULL OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status='paid') THEN RETURN false; END IF;
UPDATE public.safebm_card_cycles SET state='paid',payment_intent=p_intent WHERE vault_id=p_vault AND due_at=p_due AND state='reserved';
IF NOT FOUND THEN RETURN false; END IF;
INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id) SELECT v.user_id,'adjustment','Renovação Safe BM no cartão: '||coalesce(v.bm_name,''),0,coalesce(balance,0),v.id::text FROM public.profiles WHERE user_id=v.user_id;
UPDATE public.safe_bm_vaults SET last_billing_at=now(),next_billing_at=now()+interval '1 month',billing_status='paid',status='active',grace_notifications='{}'::jsonb WHERE id=v.id;
RETURN true; END; $$;
REVOKE ALL ON FUNCTION public.safebm_claim_card(uuid,timestamptz),public.safebm_finish_card(uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_claim_card(uuid,timestamptz),public.safebm_finish_card(uuid,timestamptz,text) TO service_role;
DO $$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_debit_once(uuid,timestamptz)'::regprocedure) INTO s;
IF position('safebm_card_cycles' in s)=0 THEN
s:=replace(s,'IF v.subscription_price IS NULL', 'IF EXISTS(SELECT 1 FROM public.safebm_card_cycles WHERE vault_id=p_vault AND due_at=p_due) OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status=''pending'' AND order_id IS NOT NULL) THEN RETURN ''skip''; END IF; IF v.subscription_price IS NULL');
IF position('safebm_card_cycles' in s)=0 THEN RAISE EXCEPTION 'debit guard mismatch'; END IF;
EXECUTE s; END IF; END $$;